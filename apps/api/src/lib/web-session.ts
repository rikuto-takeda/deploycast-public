/** ログインの Cookie。サーバーにはトークンのハッシュだけを保存する */
import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { first, run } from "../db.ts";
import { hmacSha256Hex, randomToken, sha256Hex } from "./crypto.ts";
import { addSeconds, nowIso } from "./time.ts";

const COOKIE = "dc_session";
const TTL_SECONDS = 30 * 24 * 3600;

export interface CurrentUser {
  id: string;
  githubLogin: string;
  /** GitHub の数値のユーザー ID（ログイン名と違い、変わらない） */
  githubUserId: number;
  /** このログインをした時刻（運営者の画面で、ログインし直しを求めるのに使う） */
  sessionCreatedAt: string;
  /** フォームの CSRF 対策用。ログイントークンから導く */
  csrf: string;
}

type Ctx = Context<{ Bindings: Env }>;

function secure(c: Ctx): boolean {
  return new URL(c.req.url).protocol === "https:";
}

export async function startSession(c: Ctx, userId: string): Promise<void> {
  const token = randomToken();
  const now = nowIso();
  await run(
    c.env.DB,
    "INSERT INTO web_sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
    await sha256Hex(token),
    userId,
    now,
    addSeconds(now, TTL_SECONDS),
  );
  setCookie(c, COOKIE, token, { httpOnly: true, secure: secure(c), sameSite: "Lax", path: "/", maxAge: TTL_SECONDS });
}

export async function currentUser<E extends { Bindings: Env }>(c: Context<E>): Promise<CurrentUser | null> {
  const token = getCookie(c, COOKIE);
  if (token === undefined) return null;
  const row = await first<{ id: string; github_login: string; github_user_id: number; created_at: string }>(
    c.env.DB,
    `SELECT u.id, u.github_login, u.github_user_id, s.created_at FROM web_sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.expires_at > ?`,
    await sha256Hex(token),
    nowIso(),
  );
  if (row === null) return null;
  return { id: row.id, githubLogin: row.github_login, githubUserId: row.github_user_id, sessionCreatedAt: row.created_at, csrf: await hmacSha256Hex(token, "csrf") };
}

export async function endSession(c: Ctx): Promise<void> {
  const token = getCookie(c, COOKIE);
  if (token !== undefined) await run(c.env.DB, "DELETE FROM web_sessions WHERE token_hash = ?", await sha256Hex(token));
  deleteCookie(c, COOKIE, { path: "/" });
}
