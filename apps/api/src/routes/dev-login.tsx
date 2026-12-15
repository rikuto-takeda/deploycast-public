/**
 * ローカルだけの開発用ログイン。GitHub を通らずに、ログインの後の流れ（登録時のページ・利用規約への同意など）を試す。
 *
 * - PUBLIC_URL が http://localhost で、かつリクエストも localhost から来たときだけ動く。それ以外は 404（本番では使えない）
 * - 決まった開発用のユーザー（GitHub の ID は使われない負の値）でログインし、本物のログインと同じ決め方で行き先へ送る
 * - /__dev/reset で、そのユーザーのアンケートと利用規約への同意を消し、最初からやり直せる
 */
import { Hono } from "hono";
import type { Context } from "hono";
import { first, run } from "../db.ts";
import { encrypt, newId, randomToken } from "../lib/crypto.ts";
import { nowIso } from "../lib/time.ts";
import { startSession } from "../lib/web-session.ts";
import { afterLogin } from "./auth.tsx";

const DEV_GITHUB_USER_ID = -1;
const DEV_LOGIN = "dev-user";

function localOnly(c: Context<{ Bindings: Env }>): boolean {
  const host = new URL(c.req.url).hostname;
  return c.env.PUBLIC_URL.startsWith("http://localhost") && (host === "localhost" || host === "127.0.0.1");
}

async function devUserId(env: Env): Promise<string> {
  const existing = await first<{ id: string }>(env.DB, "SELECT id FROM users WHERE github_user_id = ?", DEV_GITHUB_USER_ID);
  if (existing !== null) return existing.id;
  const id = newId();
  await run(
    env.DB,
    "INSERT INTO users (id, github_user_id, github_login, repo_key_enc, created_at) VALUES (?, ?, ?, ?, ?)",
    id,
    DEV_GITHUB_USER_ID,
    DEV_LOGIN,
    await encrypt(env.ENCRYPTION_KEY, randomToken(32)),
    nowIso(),
  );
  return id;
}

export const devLogin = new Hono<{ Bindings: Env }>();

devLogin.get("/__dev/login", async (c) => {
  if (!localOnly(c)) return c.notFound();
  const userId = await devUserId(c.env);
  await startSession(c, userId);
  return c.redirect(await afterLogin(c.env, userId, c.req.query("next")));
});

devLogin.get("/__dev/reset", async (c) => {
  if (!localOnly(c)) return c.notFound();
  const userId = await devUserId(c.env);
  await run(c.env.DB, "DELETE FROM user_surveys WHERE user_id = ?", userId);
  await run(c.env.DB, "DELETE FROM terms_acceptances WHERE user_id = ?", userId);
  return c.text("開発用ユーザーのアンケートと利用規約への同意を消しました。/__dev/login からやり直せます。");
});
