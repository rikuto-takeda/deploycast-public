/**
 * 問い合わせ（要件定義書 §4.6）。ヘッダーの「お問い合わせ」から送り、運営者の画面（/admin/inquiries）だけで読む。
 * 研究には使わない。退会の消去（ADR 0017）で消す
 */
import { all, first, run } from "../db.ts";
import { newId } from "../lib/crypto.ts";

export const INQUIRY_CATEGORIES = [
  { value: "bug", label: "バグ", note: "動かない・表示がおかしい" },
  { value: "feature", label: "実装してほしい機能", note: "あったらうれしいこと" },
  { value: "trouble", label: "困っていること", note: "使い方がわからない・設定できない" },
  { value: "other", label: "その他", note: "" },
] as const;
export type InquiryCategory = (typeof INQUIRY_CATEGORIES)[number]["value"];

export const INQUIRY_BODY_MAX = 4000;
/** 1人が1日（24時間）に送れる数 */
export const INQUIRY_DAILY_LIMIT = 10;

export function categoryLabel(v: string): string {
  return INQUIRY_CATEGORIES.find((c) => c.value === v)?.label ?? v;
}

/** どの画面から開いたか：サイト内のパスだけ（クエリ・外部の URL は持たない） */
export function pagePathOf(raw: string | undefined | null, origin: string): string | null {
  if (raw === undefined || raw === null || raw === "") return null;
  try {
    const u = new URL(raw, origin);
    if (u.origin !== new URL(origin).origin || u.pathname === "/contact") return null;
    return u.pathname.slice(0, 200);
  } catch {
    return null;
  }
}

export type InquiryInput = { category: InquiryCategory; body: string; pagePath: string | null };

export function parseInquiry(form: Record<string, unknown>): { ok: true; value: InquiryInput } | { ok: false; error: "category" | "body" | "long" } {
  const category = INQUIRY_CATEGORIES.find((c) => c.value === form["category"])?.value;
  if (category === undefined) return { ok: false, error: "category" };
  const body = typeof form["body"] === "string" ? form["body"].replace(/\r\n/g, "\n").trim() : "";
  if (body === "") return { ok: false, error: "body" };
  if (Array.from(body).length > INQUIRY_BODY_MAX) return { ok: false, error: "long" };
  const page = typeof form["page"] === "string" && form["page"].startsWith("/") && !form["page"].startsWith("//") ? form["page"].slice(0, 200) : null;
  return { ok: true, value: { category, body, pagePath: page } };
}

/** 保存する。1日の上限を超えていたら保存せずに "limit" */
export async function saveInquiry(db: D1Database, userId: string, input: InquiryInput, now: string): Promise<"ok" | "limit"> {
  const since = new Date(Date.parse(now) - 86_400_000).toISOString();
  const sent = await first<{ n: number }>(db, "SELECT COUNT(*) AS n FROM inquiries WHERE user_id = ? AND created_at > ?", userId, since);
  if ((sent?.n ?? 0) >= INQUIRY_DAILY_LIMIT) return "limit";
  await run(
    db,
    "INSERT INTO inquiries (id, user_id, category, body, page_path, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    newId(),
    userId,
    input.category,
    input.body,
    input.pagePath,
    now,
  );
  return "ok";
}

export interface InquiryRow {
  id: string;
  category: string;
  body: string;
  pagePath: string | null;
  createdAt: string;
  handledAt: string | null;
  githubLogin: string | null;
}

export async function listInquiries(db: D1Database, limit = 200): Promise<InquiryRow[]> {
  const rows = await all<{ id: string; category: string; body: string; page_path: string | null; created_at: string; handled_at: string | null; github_login: string | null }>(
    db,
    `SELECT i.id, i.category, i.body, i.page_path, i.created_at, i.handled_at, u.github_login
       FROM inquiries i LEFT JOIN users u ON u.id = i.user_id
      ORDER BY i.handled_at IS NOT NULL, i.created_at DESC LIMIT ?`,
    limit,
  );
  return rows.map((r) => ({ id: r.id, category: r.category, body: r.body, pagePath: r.page_path, createdAt: r.created_at, handledAt: r.handled_at, githubLogin: r.github_login }));
}

export async function setInquiryHandled(db: D1Database, id: string, handled: boolean, now: string): Promise<void> {
  await run(db, "UPDATE inquiries SET handled_at = ? WHERE id = ?", handled ? now : null, id);
}
