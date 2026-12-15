/**
 * 退会の手続き中（猶予の間）の人を、取り消しの画面より先に進ませない（ADR 0017）。
 *
 * 退会するとログインの状態はすべて消えるので、手続き中の人がログインしているのは、退会の後にもう一度ログインしたときだけ。
 * そのログインで開けるのは、取り消し・ログアウト・説明のページだけにする。ほかの画面は取り消しの画面へ送る（画面以外の操作は 403）
 */
import type { MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import { first } from "../db.ts";
import { sha256Hex } from "./crypto.ts";

const SESSION_COOKIE = "dc_session";
export const RESTORE_PATH = "/account/restore";

/** 手続き中でも開けるパス */
const ALLOWED = new Set([RESTORE_PATH, "/logout", "/account/withdrawn", "/terms", "/", "/login", "/auth/callback", "/healthz"]);

function allowed(path: string): boolean {
  // 送信専用キーで使う API と GitHub の Webhook は、ログインの Cookie を使わない
  return ALLOWED.has(path) || path.startsWith("/v1/") || path.startsWith("/webhooks") || path.startsWith("/__dev/");
}

export const withdrawalGuard: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  const token = getCookie(c, SESSION_COOKIE);
  if (token === undefined || allowed(new URL(c.req.url).pathname)) return next();
  const row = await first<{ withdrawn_at: string | null }>(
    c.env.DB,
    `SELECT u.withdrawn_at FROM web_sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND u.withdrawn_at IS NOT NULL AND u.purged_at IS NULL`,
    await sha256Hex(token),
  );
  if (row === null) return next();
  return c.req.method === "GET" || c.req.method === "HEAD" ? c.redirect(RESTORE_PATH) : c.text("forbidden", 403);
};
