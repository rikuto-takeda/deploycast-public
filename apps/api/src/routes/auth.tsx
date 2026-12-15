/** GitHub でログイン（GitHub App のユーザー認可）。要件定義書 §4.6 */
import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { all, first, run } from "../db.ts";
import { connectedDevices, saveRefreshToken, syncUserAccess } from "../domain/access.ts";
import { ensureInstallation } from "../domain/github-events.ts";
import { appConfig, authorizeUrl, exchangeCode, getUser } from "../github/client.ts";
import { encrypt, newId, randomToken } from "../lib/crypto.ts";
import { CHOOSE_REPOS, CONNECT_PC, DASHBOARD } from "../lib/paths.ts";
import { nowIso } from "../lib/time.ts";
import { currentUser, endSession, startSession } from "../lib/web-session.ts";
import { Layout } from "../views/layout.tsx";
import { needsWelcome } from "../domain/survey.ts";
import { pendingWithdrawal } from "../domain/withdrawal.ts";
import { account, RESTORE_PATH } from "./account.tsx";
import { devLogin } from "./dev-login.tsx";
import { contact } from "./contact.tsx";
import { survey, welcomePath } from "./survey.tsx";

const STATE_COOKIE = "dc_oauth";

/** ログイン後に戻ってよいのは、このサイト内のパスだけ */
export function safeNext(next: string | undefined): string {
  return next !== undefined && next.startsWith("/") && !next.startsWith("//") ? next : "/";
}

export const auth = new Hono<{ Bindings: Env }>();

// 登録時のページ：アンケートと利用規約への同意（ADR 0016）
auth.route("/", survey);
// 退会と、その取り消し（ADR 0017）
auth.route("/", account);
// 問い合わせ（要件定義書 §4.6）
auth.route("/", contact);
// ローカルだけの開発用ログイン（GitHub を通らずに、ログインの後の流れを試す）
auth.route("/", devLogin);

auth.get("/login", (c) => {
  // GitHub App がまだ登録されていない（ID が未設定）なら、GitHub に飛ばさずに知らせる
  if (!c.env.GITHUB_CLIENT_ID || c.env.GITHUB_CLIENT_ID === "unset") {
    return c.html(
      <Layout title="ログインは準備中です">
        <h1>ログインは準備中です</h1>
        <p>GitHub との接続の設定がまだ終わっていません。しばらくしてからもう一度お試しください。</p>
      </Layout>,
      503,
    );
  }
  const state = randomToken(16);
  const next = safeNext(c.req.query("next"));
  setCookie(c, STATE_COOKIE, `${state}|${next}`, {
    httpOnly: true,
    secure: new URL(c.req.url).protocol === "https:",
    sameSite: "Lax",
    path: "/auth",
    maxAge: 600,
  });
  return c.redirect(authorizeUrl(appConfig(c.env), `${c.env.PUBLIC_URL}/auth/callback`, state));
});

auth.get("/auth/callback", async (c) => {
  const [expectedState, next] = (getCookie(c, STATE_COOKIE) ?? "").split("|");
  deleteCookie(c, STATE_COOKIE, { path: "/auth" });
  const code = c.req.query("code");
  if (code === undefined || expectedState === undefined || expectedState === "" || c.req.query("state") !== expectedState) {
    return c.html(
      <Layout title="ログインできませんでした">
        <h1>ログインできませんでした</h1>
        <p>時間が経ちすぎたか、別のタブで操作した可能性があります。</p>
        <p>
          <a href="/login">もう一度ログインする</a>
        </p>
      </Layout>,
      400,
    );
  }

  const tokens = await exchangeCode(appConfig(c.env), code, `${c.env.PUBLIC_URL}/auth/callback`);
  const gh = await getUser(tokens.accessToken);
  const now = nowIso();

  const existing = await first<{ id: string }>(c.env.DB, "SELECT id FROM users WHERE github_user_id = ?", gh.id);
  const userId = existing?.id ?? newId();
  if (existing === null) {
    await run(
      c.env.DB,
      "INSERT INTO users (id, github_user_id, github_login, repo_key_enc, created_at) VALUES (?, ?, ?, ?, ?)",
      userId,
      gh.id,
      gh.login,
      await encrypt(c.env.ENCRYPTION_KEY, randomToken(32)),
      now,
    );
  } else {
    await run(c.env.DB, "UPDATE users SET github_login = ? WHERE id = ?", gh.login, userId);
  }
  await saveRefreshToken(c.env, userId, tokens.refreshToken, tokens.refreshExpiresAt);
  await startSession(c, userId);
  try {
    await syncUserAccess(c.env, userId, now, tokens.accessToken);
  } catch (err) {
    console.error("sync access failed", err instanceof Error ? err.message : err);
  }

  return c.redirect(await afterLogin(c.env, userId, next));
});

/** ログインした後の行き先。開発用のログイン（dev-login.tsx）も同じ決め方を使う */
export async function afterLogin(env: Env, userId: string, next: string | undefined): Promise<string> {
  // 退会の手続き中（猶予の間）なら、取り消すかどうかを先に聞く（ADR 0017）
  if ((await pendingWithdrawal(env.DB, userId)) !== null) return RESTORE_PATH;
  // まだなら、先に登録時のページ（アンケートと利用規約への同意）を出す（ADR 0016）。
  // CLI の承認なども、利用規約に同意してから進む（同意の前にデータを受け取らないため）
  const welcome = await needsWelcome(env.DB, userId);
  // CLI の承認など、行き先が決まっていればそちらを優先する
  const destination = safeNext(next);
  if (destination !== "/" && destination !== DASHBOARD) return welcome ? welcomePath(destination) : destination;
  // まだリポジトリが1つもなければ、記録するリポジトリを選ぶページへ（App が未インストールなら、そこで GitHub へ案内する。要件定義書 §4.6）
  const hasProjects = (await userProjects(env.DB, userId)).length > 0;
  // リポジトリがあっても PC をまだつないでいなければ、PC のつなぎ方へ（共有のリポジトリに招かれた人など。ADR 0021）
  const home = !hasProjects ? CHOOSE_REPOS : (await connectedDevices(env.DB, userId)) === 0 ? CONNECT_PC : DASHBOARD;
  if (welcome) return welcomePath(home);
  return home;
}

/**
 * GitHub で App を入れ終えて（または許可するリポジトリを変えて）戻ってくる先（App の Setup URL）。
 * 記録するリポジトリはここでは決めず、DeployCast の選ぶページへ送る（要件定義書 §4.6）
 */
auth.get("/github/setup", async (c) => {
  const user = await currentUser(c);
  const installationId = Number(c.req.query("installation_id"));
  if (user === null) {
    return c.redirect(`/login?next=${encodeURIComponent(`/github/setup?installation_id=${c.req.query("installation_id") ?? ""}`)}`);
  }
  if (Number.isSafeInteger(installationId) && installationId > 0) {
    await ensureInstallation(c.env.DB, installationId, null, null, nowIso());
  }
  // まだなら、選ぶページの前に登録時のページを出す（ADR 0016）
  return c.redirect((await needsWelcome(c.env.DB, user.id)) ? welcomePath(CHOOSE_REPOS) : CHOOSE_REPOS);
});

/** ユーザーが GitHub 上でアクセスでき、DeployCast に追加されているリポジトリ */
export async function userProjects(db: D1Database, userId: string): Promise<{ id: string; full_name: string }[]> {
  return all(
    db,
    `SELECT DISTINCT p.id, p.full_name FROM user_repo_access a JOIN projects p ON p.id = a.project_id
      WHERE a.user_id = ? AND p.removed_at IS NULL ORDER BY p.full_name`,
    userId,
  );
}

auth.post("/logout", async (c) => {
  await endSession(c);
  return c.redirect("/");
});
