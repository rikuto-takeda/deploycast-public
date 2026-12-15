import { afterEach, describe, expect, it, vi } from "vitest";
import { all, first } from "../src/db.ts";
import { call, seedUser, testEnv, testPrivateKeyPem } from "./helpers.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

const INSTALL_URL = "https://github.com/apps/atoikura-dev/installations/new";
const WELCOME = `/welcome?next=${encodeURIComponent("/repos/choose")}`;

/** 記録するリポジトリを選ぶページから CSRF を取り、選んだリポジトリを保存する */
async function choose(e: Env, session: string, repoIds: number[]) {
  const html = await (await call(e, "/repos/choose", { headers: { cookie: session } })).text();
  const csrf = /name="csrf" value="([^"]+)"/.exec(html)?.[1] ?? "";
  const body = new URLSearchParams([["csrf", csrf], ...repoIds.map((id) => ["repo", String(id)])]);
  return call(e, "/repos/choose", { method: "POST", headers: { cookie: session, "content-type": "application/x-www-form-urlencoded" }, body, redirect: "manual" });
}

/** GitHub のログイン・API を真似る。installed にあるリポジトリが、App のインストール先 */
function fakeGitHub(opts: { userId: number; installed: { id: number; full_name: string }[]; selection?: "all" | "selected" }) {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === "https://github.com/login/oauth/access_token") {
      return Response.json({ access_token: "ghu_x", refresh_token: "ghr_x", refresh_token_expires_in: 15_000_000 });
    }
    if (url.endsWith("/user")) return Response.json({ id: opts.userId, login: `gh${opts.userId}` });
    if (url.endsWith("/user/installations?per_page=100")) {
      return Response.json({ installations: opts.installed.length > 0 ? [{ id: 77, repository_selection: opts.selection ?? "selected" }] : [] });
    }
    const repos = opts.installed.map((r) => ({ ...r, private: true }));
    if (url.includes("/user/installations/77/repositories")) return Response.json({ repositories: repos });
    if (url.includes("/app/installations/77/access_tokens")) return Response.json({ token: "ghs_x" });
    if (url.includes("/installation/repositories")) return Response.json({ repositories: repos });
    return new Response("not found", { status: 404 });
  });
}

async function login(e: Env, next = "/") {
  const start = await call(e, `/login?next=${encodeURIComponent(next)}`, { redirect: "manual" });
  const state = new URL(start.headers.get("location") ?? "").searchParams.get("state") ?? "";
  const oauthCookie = (start.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const res = await call(e, `/auth/callback?code=abc&state=${state}`, { headers: { cookie: oauthCookie }, redirect: "manual" });
  const session = /dc_session=[^;]+/.exec(res.headers.getSetCookie().join(";"))?.[0] ?? "";
  return { res, session };
}

/** 登録時のページから CSRF を取り、答える。action に skip を渡すと、答えずに送る（必須なので通らない）。terms：利用規約に同意するか */
async function survey(
  e: Env,
  session: string,
  action: "answer" | "skip" = "answer",
  answers: Record<string, string> = { role: "mid", ai_tool_experience: "gt_1y", stack_familiarity: "expert", engineer_years: "3_10y", ai_billing: "subscription" },
  terms = true,
  path = "/welcome?next=install",
) {
  const page = await call(e, path, { headers: { cookie: session } });
  const html = await page.text();
  const csrf = /name="csrf" value="([^"]+)"/.exec(html)?.[1] ?? "";
  const next = /name="next" value="([^"]+)"/.exec(html)?.[1] ?? "dashboard";
  const body = new URLSearchParams({ csrf, next: next.replaceAll("&amp;", "&"), action, ...(action === "answer" ? answers : {}), ...(terms ? { terms: "agree" } : {}) });
  return call(e, "/welcome", { method: "POST", headers: { cookie: session, "content-type": "application/x-www-form-urlencoded" }, body, redirect: "manual" });
}

describe("onboarding", () => {
  it("asks the survey first, then guides a new user to install the App before choosing repositories", async () => {
    const { env } = testEnv();
    fakeGitHub({ userId: 501, installed: [] });
    const { res, session } = await login(env);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(WELCOME);
    const answered = await survey(env, session, undefined, undefined, true, WELCOME);
    expect(answered.headers.get("location")).toBe("/repos/choose");
    // App がまだないので、GitHub で何をするかを先に説明してから送る
    const guide = await (await call(env, "/repos/choose", { headers: { cookie: session } })).text();
    expect(guide).toContain("GitHub とつなぎましょう");
    expect(guide).toContain(`class="button" href="${INSTALL_URL}"`);
    const user = await first<{ gh_refresh_token_enc: string | null }>(env.DB, "SELECT gh_refresh_token_enc FROM users WHERE github_user_id = 501");
    expect(user?.gh_refresh_token_enc).toMatch(/^v1\./); // 暗号化して保存
  });

  it("keeps a pending destination such as CLI approval, after the terms are accepted", async () => {
    const { env } = testEnv();
    fakeGitHub({ userId: 502, installed: [] });
    const { res, session } = await login(env, "/cli/approve?code=ABCD-EFGH");
    const welcome = res.headers.get("location") ?? "";
    expect(welcome).toBe(`/welcome?next=${encodeURIComponent("/cli/approve?code=ABCD-EFGH")}`);
    const done = await survey(env, session, "answer", undefined, true, welcome);
    expect(done.headers.get("location")).toBe("/cli/approve?code=ABCD-EFGH");
    // 同意した後は、まっすぐ行き先へ
    const again = await login(env, "/cli/approve?code=ABCD-EFGH");
    expect(again.res.headers.get("location")).toBe("/cli/approve?code=ABCD-EFGH");
  });

  it("lets the user choose repositories in DeployCast after coming back from GitHub", async () => {
    const { env: base } = testEnv();
    const env = { ...base, GITHUB_APP_PRIVATE_KEY: await testPrivateKeyPem() };
    fakeGitHub({ userId: 503, installed: [] });
    const { session } = await login(env);
    await survey(env, session, undefined, undefined, true, WELCOME);

    vi.restoreAllMocks();
    fakeGitHub({ userId: 503, installed: [{ id: 880001, full_name: "Me/Sandbox" }, { id: 880009, full_name: "Me/Other" }] });
    const back = await call(env, "/github/setup?installation_id=77&setup_action=install", { headers: { cookie: session }, redirect: "manual" });
    expect(back.headers.get("location")).toBe("/repos/choose");
    // 戻っただけでは記録しない
    expect(await first(env.DB, "SELECT id FROM projects WHERE github_repo_id IN (880001, 880009)")).toBeNull();
    const list = await (await call(env, "/repos/choose", { headers: { cookie: session } })).text();
    expect(list).toContain("記録するリポジトリ");
    expect(list).toContain('value="880001"');
    expect(list).toContain('value="880009"');
    expect(list).not.toMatch(/<input[^>]*checked/);
    // GitHub 側で絞っているので、足す場所を添えて GitHub の画面へのリンクを出す
    expect(list).toContain("「リポジトリへのアクセス」");
    expect(list).toContain(`href="${INSTALL_URL}"`);

    // 1つだけ選ぶ。アクセスできないリポジトリの番号は無視する
    const saved = await choose(env, session, [880001, 999999]);
    // PC をまだつないでいないので、ダッシュボードの前にコマンドを案内する（Mac・Windows）
    expect(saved.headers.get("location")).toBe("/connect");
    const connect = await (await call(env, "/connect", { headers: { cookie: session } })).text();
    expect(connect).toContain('data-copy="npx deploycast init"');
    expect(connect).toContain('data-copy="npx.cmd deploycast init"');
    expect(connect).toContain('href="/dashboard"');
    expect(await all(env.DB, "SELECT github_repo_id FROM projects WHERE removed_at IS NULL AND github_repo_id IN (880001, 880009, 999999)")).toEqual([
      { github_repo_id: 880001 },
    ]);

    // ダッシュボードの入口は一覧を出さず、そのリポジトリの概要へ移動する
    const home = await call(env, "/dashboard", { headers: { cookie: session }, redirect: "manual" });
    expect(home.headers.get("location")).toMatch(/^\/p\/[0-9a-f-]+$/);
    const dash = await (await call(env, home.headers.get("location") ?? "", { headers: { cookie: session } })).text();
    expect(dash).toContain(">sandbox<"); // サイドバーにはオーナー名を省いて出す
    expect(dash).toContain("見込みは、もうすぐ出せます");
    const repos = await (await call(env, "/repos", { headers: { cookie: session } })).text();
    expect(repos).toContain("記録するリポジトリを選び直す");
    expect(repos).toContain('href="/repos/choose"');

    // 外すと記録をやめる（行は消さない）
    const none = await choose(env, session, []);
    expect(none.headers.get("location")).toBe("/repos/choose?saved=none");
    expect(await first<{ removed_at: string | null }>(env.DB, "SELECT removed_at FROM projects WHERE github_repo_id = 880001")).toMatchObject({
      removed_at: expect.any(String),
    });
  });

  it("does not link to the GitHub settings page when every repository is already allowed", async () => {
    const { env } = testEnv();
    fakeGitHub({ userId: 505, installed: [{ id: 880003, full_name: "me/all" }], selection: "all" });
    const { session } = await login(env);
    await survey(env, session, undefined, undefined, true, WELCOME);
    const list = await (await call(env, "/repos/choose", { headers: { cookie: session } })).text();
    expect(list).toContain('value="880003"');
    // 「すべてのリポジトリ」なので、自分のインストールの設定画面へのリンクは出さない（持ち主への頼みの文面にある URL は、まだ入れていない人向け）
    expect(list).not.toContain("「リポジトリへのアクセス」");
    expect(list).not.toContain(`href="${INSTALL_URL}"`);
    // 組織に入れる案内は、入れる先を選ぶ画面へ（インストール済みの設定画面には直接送らない）
    expect(list).toContain("https://github.com/apps/atoikura-dev/installations/select_target");
  });

  it("goes to the dashboard when the user already has repositories", async () => {
    const { env: base } = testEnv();
    const env = { ...base, GITHUB_APP_PRIVATE_KEY: await testPrivateKeyPem() };
    fakeGitHub({ userId: 504, installed: [{ id: 880002, full_name: "me/app" }] });
    // 既にインストール済み（Webhook で作られたプロジェクト）
    await call(env, "/healthz");
    const { session } = await login(env);
    await survey(env, session, undefined, undefined, true, WELCOME);
    await choose(env, session, [880002]);
    // リポジトリはあるが PC をまだつないでいないので、PC のつなぎ方へ（ADR 0021）
    const again = await login(env);
    expect(again.res.headers.get("location")).toBe("/connect");
    const user = await first<{ id: string }>(env.DB, "SELECT id FROM users WHERE github_user_id = 504");
    await env.DB.prepare("INSERT INTO api_keys (id, user_id, key_hash, device_name, scope, created_at) VALUES ('k504', ?, 'h504', 'mac', 'ingest', '2026-10-01T00:00:00Z')").bind(user?.id).run();
    const third = await login(env);
    expect(third.res.headers.get("location")).toBe("/dashboard");
  });

  it("sends the dashboard to the repository chooser when there are no repositories", async () => {
    const { env } = testEnv();
    const user = await seedUser(env);
    const home = await call(env, "/dashboard", { headers: { cookie: user.sessionCookie }, redirect: "manual" });
    expect(home.headers.get("location")).toBe("/repos/choose");
  });

  it("explains instead of sending users to GitHub when the App is not configured yet", async () => {
    const { env } = testEnv();
    const res = await call({ ...env, GITHUB_CLIENT_ID: "" }, "/login", { redirect: "manual" });
    expect(res.status).toBe(503);
    expect(await res.text()).toContain("ログインは準備中です");
  });

  it("requires login to come back from GitHub", async () => {
    const { env } = testEnv();
    const res = await call(env, "/github/setup?installation_id=77", { redirect: "manual" });
    expect(res.headers.get("location")).toContain("/login?next=");
  });
});

describe("signup survey (ADR 0016)", () => {
  it("stores the answers with the survey version, and does not ask again", async () => {
    const { env } = testEnv();
    const user = await seedUser(env);
    const res = await survey(env, user.sessionCookie);
    expect(res.headers.get("location")).toBe("/repos/choose");
    expect(await all(env.DB, "SELECT survey_version, role, ai_tool_experience, stack_familiarity, engineer_years, ai_billing, skipped FROM user_surveys WHERE user_id = ?", user.id)).toEqual([
      { survey_version: "2026-10-08.2", role: "mid", ai_tool_experience: "gt_1y", stack_familiarity: "expert", engineer_years: "3_10y", ai_billing: "subscription", skipped: 0 },
    ]);
    const again = await call(env, "/welcome", { headers: { cookie: user.sessionCookie }, redirect: "manual" });
    expect(again.headers.get("location")).toBe("/dashboard");
  });

  it("does not let people go on without answering", async () => {
    const { env } = testEnv();
    const user = await seedUser(env);
    const page = await (await call(env, "/welcome", { headers: { cookie: user.sessionCookie } })).text();
    expect(page).not.toContain("答えずに進む");
    const skipped = await survey(env, user.sessionCookie, "skip");
    expect(skipped.status).toBe(400);
    expect(await skipped.text()).toContain("すべての質問で選んでください");
    expect(await all(env.DB, "SELECT * FROM user_surveys WHERE user_id = ?", user.id)).toEqual([]);
    // 古い「答えずに進む」の記録しかない人にも、もう一度出す
    await env.DB.prepare("INSERT INTO user_surveys (user_id, survey_version, skipped, answered_at) VALUES (?, 'old', 1, ?)").bind(user.id, new Date().toISOString()).run();
    expect(await (await call(env, "/welcome", { headers: { cookie: user.sessionCookie } })).text()).toContain("はじめに、5つだけ");
  });

  it("shows the form again with an error when an answer is missing or made up", async () => {
    const { env } = testEnv();
    const user = await seedUser(env);
    const missing = await survey(env, user.sessionCookie, "answer", { role: "mid", ai_tool_experience: "gt_1y" });
    expect(missing.status).toBe(400);
    const html = await missing.text();
    expect(html).toContain("すべての質問で選んでください");
    expect(html).toMatch(/value="mid" required="" checked=""|value="mid" required checked/);
    const madeUp = await survey(env, user.sessionCookie, "answer", { role: "ceo", ai_tool_experience: "gt_1y", stack_familiarity: "new", engineer_years: "1_3y", ai_billing: "api" });
    expect(madeUp.status).toBe(400);
    expect(await all(env.DB, "SELECT * FROM user_surveys WHERE user_id = ?", user.id)).toEqual([]);
  });

  it("asks once more, with the previous answers filled in, when questions were added (billing and engineering years)", async () => {
    const { env } = testEnv();
    const user = await seedUser(env);
    await env.DB.prepare("INSERT INTO terms_acceptances (user_id, terms_version, accepted_at) VALUES (?, 'v', ?)").bind(user.id, new Date().toISOString()).run();
    await env.DB.prepare("INSERT INTO user_surveys (user_id, survey_version, role, ai_tool_experience, stack_familiarity, skipped, answered_at) VALUES (?, '2026-10-08.1', 'senior', 'gt_1y', 'expert', 0, '2026-10-01T00:00:00.000Z')").bind(user.id).run();
    const html = await (await call(env, "/welcome", { headers: { cookie: user.sessionCookie } })).text();
    expect(html).toContain("開発に使う AI の支払い方");
    expect(html).toMatch(/value="senior" required="" checked=""|value="senior" required checked/);
  });

  it("does not show the survey in the settings (it is asked at the first login only)", async () => {
    const { env } = testEnv();
    const user = await seedUser(env);
    const settings = await (await call(env, "/settings", { headers: { cookie: user.sessionCookie } })).text();
    expect(settings).not.toContain("あなたについて");
    expect(settings).not.toContain('name="role"');
    const csrf = /name="csrf" value="([^"]+)"/.exec(settings)?.[1] ?? "";
    const res = await call(env, "/settings/survey", {
      method: "POST",
      headers: { cookie: user.sessionCookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ csrf, role: "junior" }),
      redirect: "manual",
    });
    expect(res.status).toBe(404);
  });

  it("requires agreeing to the terms, and saves nothing until then", async () => {
    const { env } = testEnv();
    const user = await seedUser(env);
    const page = await (await call(env, "/welcome", { headers: { cookie: user.sessionCookie } })).text();
    expect(page).toContain('<dialog id="terms-dialog"');
    expect(page).toContain("data-terms-open");
    const res = await survey(env, user.sessionCookie, "answer", undefined, false);
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("利用規約に同意してください");
    expect(await all(env.DB, "SELECT * FROM user_surveys WHERE user_id = ?", user.id)).toEqual([]);
    expect(await all(env.DB, "SELECT * FROM terms_acceptances WHERE user_id = ?", user.id)).toEqual([]);
    await survey(env, user.sessionCookie);
    expect(await all(env.DB, "SELECT terms_version FROM terms_acceptances WHERE user_id = ?", user.id)).toEqual([{ terms_version: "2026-10-08-draft.3" }]);
  });

  it("asks for consent only once, even after the terms version changes, and shows the terms at /terms", async () => {
    const { env } = testEnv();
    const user = await seedUser(env);
    await survey(env, user.sessionCookie);
    await env.DB.prepare("UPDATE terms_acceptances SET terms_version = 'old' WHERE user_id = ?").bind(user.id).run();
    const page = await call(env, "/welcome", { headers: { cookie: user.sessionCookie }, redirect: "manual" });
    expect(page.headers.get("location")).toBe("/dashboard");
    const terms = await call(env, "/terms");
    expect(terms.status).toBe(200);
    expect(await terms.text()).toContain("第1条");
  });

  it("rejects posts without the CSRF token, and asks for login first", async () => {
    const { env } = testEnv();
    const user = await seedUser(env);
    const forged = await call(env, "/welcome", {
      method: "POST",
      headers: { cookie: user.sessionCookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ csrf: "x", action: "skip" }),
    });
    expect(forged.status).toBe(403);
    const anon = await call(env, "/welcome", { redirect: "manual" });
    expect(anon.headers.get("location")).toContain("/login?next=");
  });
});

describe("local-only dev login", () => {
  it("is not available unless running on localhost", async () => {
    const { env } = testEnv();
    const res = await call({ ...env, PUBLIC_URL: "https://deploycast.example" }, "/__dev/login", { redirect: "manual" });
    expect(res.status).toBe(404);
    expect((await call({ ...env, PUBLIC_URL: "https://deploycast.example" }, "/__dev/reset")).status).toBe(404);
  });

  it("logs in as the dev user and goes through the welcome page, and reset starts over", async () => {
    const { env: base } = testEnv();
    const env = { ...base, PUBLIC_URL: "http://localhost:8787" };
    const res = await call(env, "/__dev/login", { redirect: "manual" });
    expect(res.headers.get("location")).toBe(WELCOME);
    const session = /dc_session=[^;]+/.exec(res.headers.getSetCookie().join(";"))?.[0] ?? "";
    await survey(env, session);
    expect((await call(env, "/__dev/login", { redirect: "manual" })).headers.get("location")).toBe("/repos/choose");
    await call(env, "/__dev/reset");
    expect((await call(env, "/__dev/login", { redirect: "manual" })).headers.get("location")).toBe(WELCOME);
  });
});
