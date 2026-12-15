/**
 * 運営者の画面（/admin 以下）の守り。研究用のデータ（復号した機能の名前を含む）を見られるので、ほかの画面より強くする。
 * 1. 運営者は、変わらない GitHub の数値 ID と、ログイン名の「両方」が設定と一致する人だけ。
 *    ログイン名だけだと、名前を変えたあとに他人が同じ名前を取れてしまう。どちらかが空なら、誰も運営者にならない
 * 2. 運営者でない人には、画面があることも見せない（ログインしていても 404）
 * 3. 運営者でも、ログインから ADMIN_REAUTH_SECONDS を過ぎていたら、GitHub でログインし直してもらう
 * 4. 開いた記録・断った記録を、すべて admin_audit に残す
 * 5. キャッシュ・検索・埋め込み・リファラで外に漏れないよう、応答のヘッダーを固める
 */
import type { Context, MiddlewareHandler } from "hono";
import { all, run } from "../db.ts";
import { hmacSha256Hex } from "./crypto.ts";
import { nowIso } from "./time.ts";
import { type CurrentUser, currentUser } from "./web-session.ts";

/** 運営者の画面の入口（ヘッダーの「管理者」） */
export const ADMIN_HOME = "/admin/research";
/** 運営者の画面で受け付ける書き込み：毎日の集計を今すぐ始める */
export const ADMIN_REFRESH_PATH = "/admin/refresh";
/** 問い合わせを対応済みにする・戻す（要件定義書 §4.6） */
export const ADMIN_INQUIRY_PATH = "/admin/inquiries/handled";
/** これまでのプロジェクトの FP を IFPUG の手順で数え直す仕事を積む（ADR 0035） */
export const ADMIN_FP_MEASURE_PATH = "/admin/fp-measure";
const ADMIN_WRITE_PATHS = new Set([ADMIN_REFRESH_PATH, ADMIN_INQUIRY_PATH, ADMIN_FP_MEASURE_PATH]);

/** ログインし直しを求めるまでの時間（12時間） */
export const ADMIN_REAUTH_SECONDS = 12 * 3600;

type Ctx = Context<{ Bindings: Env; Variables: { admin: CurrentUser } }>;

function list(v: string | undefined): string[] {
  return (v ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length > 0);
}

/** 運営者か（ID とログイン名の両方が一致したときだけ） */
export function isAdmin(env: Env, user: Pick<CurrentUser, "githubLogin" | "githubUserId">): boolean {
  const ids = list(env.ADMIN_GITHUB_USER_IDS);
  const logins = list(env.ADMIN_GITHUB_LOGINS);
  if (ids.length === 0 || logins.length === 0) return false;
  return ids.includes(String(user.githubUserId)) && logins.includes(user.githubLogin.toLowerCase());
}

export function sessionIsFresh(user: Pick<CurrentUser, "sessionCreatedAt">, now: string): boolean {
  return Date.parse(now) - Date.parse(user.sessionCreatedAt) <= ADMIN_REAUTH_SECONDS * 1000;
}

async function audit(c: Ctx, user: CurrentUser | null, outcome: "allowed" | "denied" | "reauth"): Promise<void> {
  const ip = c.req.header("cf-connecting-ip");
  await run(
    c.env.DB,
    "INSERT INTO admin_audit (user_id, github_login, path, outcome, ip_hash, at) VALUES (?, ?, ?, ?, ?, ?)",
    user?.id ?? null,
    user?.githubLogin ?? null,
    new URL(c.req.url).pathname.slice(0, 200),
    outcome,
    ip === undefined ? null : (await hmacSha256Hex(c.env.ENCRYPTION_KEY, `admin-ip:${ip}`)).slice(0, 16),
    nowIso(),
  );
}

function harden(c: Ctx): void {
  c.header("cache-control", "no-store, private");
  c.header("x-robots-tag", "noindex, nofollow, noarchive");
  c.header("referrer-policy", "no-referrer");
  c.header("x-frame-options", "DENY");
  c.header("content-security-policy", "frame-ancestors 'none'");
  c.header("x-content-type-options", "nosniff");
}

/** /admin 以下の全部に付ける。通ったら c.get("admin") で運営者を受け取れる */
export const requireAdmin: MiddlewareHandler<{ Bindings: Env; Variables: { admin: CurrentUser } }> = async (c, next) => {
  harden(c);
  // 読むだけの画面。書き換えの操作は受け付けない（例外は、毎日の集計を今すぐ始める /admin/refresh と、問い合わせの対応済みの印だけ。AI は使わず、データも消さない）
  const write = c.req.method !== "GET" && c.req.method !== "HEAD";
  if (write && !(c.req.method === "POST" && ADMIN_WRITE_PATHS.has(new URL(c.req.url).pathname))) return c.notFound();
  const user = await currentUser(c);
  if (user === null) return c.notFound(); // ログインしていない人の記録は残さない（ボットで埋まるため）
  if (!isAdmin(c.env, user)) {
    await audit(c, user, "denied");
    return c.notFound();
  }
  if (!sessionIsFresh(user, nowIso())) {
    await audit(c, user, "reauth");
    const here = new URL(c.req.url);
    const back = write ? ADMIN_HOME : here.pathname + here.search;
    return c.redirect(`/login?next=${encodeURIComponent(back)}`);
  }
  await audit(c, user, "allowed");
  c.set("admin", user);
  await next();
  harden(c);
};

export interface AuditRow {
  githubLogin: string | null;
  path: string;
  outcome: string;
  ipHash: string | null;
  at: string;
}

export async function recentAudit(db: D1Database, limit = 50): Promise<AuditRow[]> {
  const rows = await all<{ github_login: string | null; path: string; outcome: string; ip_hash: string | null; at: string }>(
    db,
    "SELECT github_login, path, outcome, ip_hash, at FROM admin_audit ORDER BY at DESC, id DESC LIMIT ?",
    limit,
  );
  return rows.map((r) => ({ githubLogin: r.github_login, path: r.path, outcome: r.outcome, ipHash: r.ip_hash, at: r.at }));
}
