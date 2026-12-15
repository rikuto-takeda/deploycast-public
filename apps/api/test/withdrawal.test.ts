import { describe, expect, it } from "vitest";
import { all, first, run } from "../src/db.ts";
import { purgeWithdrawn } from "../src/domain/withdrawal.ts";
import { afterLogin } from "../src/routes/auth.tsx";
import { call, grantAccess, ingestJob, seedProject, seedUser, snapshot, testEnv } from "./helpers.ts";

async function csrfOf(e: Env, cookie: string, path: string): Promise<string> {
  const html = await (await call(e, path, { headers: { cookie } })).text();
  return /name="csrf" value="([^"]+)"/.exec(html)?.[1] ?? "";
}

async function withdrawNow(e: Env, cookie: string) {
  const csrf = await csrfOf(e, cookie, "/account/withdraw");
  return call(e, "/account/withdraw", {
    method: "POST",
    headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ csrf }),
    redirect: "manual",
  });
}

const ingest = (e: Env, key: string) =>
  call(e, "/v1/ingest", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify({ schemaVersion: 4, sessions: [snapshot()] }) });

describe("withdrawal (ADR 0017)", () => {
  it("stops the PCs and logs out right away, keeps the records, and can be undone within 90 days", async () => {
    const { env } = testEnv();
    const user = await seedUser(env);
    const project = await seedProject(env);
    await grantAccess(env, user, project);
    const s = snapshot();
    await ingestJob(env, user, [s]);

    const page = await (await call(env, "/account/withdraw", { headers: { cookie: user.sessionCookie } })).text();
    expect(page).toContain("退会する");
    expect(page).toContain("残るもの");
    const res = await withdrawNow(env, user.sessionCookie);
    expect(res.headers.get("location")).toMatch(/^\/account\/withdrawn\?until=/);
    expect(await (await call(env, res.headers.get("location") ?? "")).text()).toContain("退会を受け付けました");

    // PC からの送信は止まり、ログインも切れる
    expect((await ingest(env, user.apiKey)).status).toBe(401);
    expect((await call(env, "/account/withdraw", { headers: { cookie: user.sessionCookie }, redirect: "manual" })).headers.get("location")).toContain("/login");
    const row = await first<{ withdrawn_at: string; purge_after: string; gh_refresh_token_enc: string | null }>(env.DB, "SELECT withdrawn_at, purge_after, gh_refresh_token_enc FROM users WHERE id = ?", user.id);
    expect(Date.parse(row!.purge_after) - Date.parse(row!.withdrawn_at)).toBe(90 * 86_400_000);
    expect(row?.gh_refresh_token_enc).toBeNull();
    // 記録は残る
    expect(await first(env.DB, "SELECT id FROM sessions WHERE id = ?", s.sessionId)).not.toBeNull();

    // 猶予の間にログインすると、取り消すかを聞かれ、取り消せる
    expect(await afterLogin(env, user.id, "/")).toBe("/account/restore");
    const again = await seedSession(env, user.id);
    const restorePage = await (await call(env, "/account/restore", { headers: { cookie: again } })).text();
    expect(restorePage).toContain("退会の手続き中です");
    const csrf = /name="csrf" value="([^"]+)"/.exec(restorePage)?.[1] ?? "";
    const restored = await call(env, "/account/restore", {
      method: "POST",
      headers: { cookie: again, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ csrf }),
      redirect: "manual",
    });
    expect(restored.headers.get("location")).toBe("/dashboard");
    expect(await first(env.DB, "SELECT withdrawn_at, purge_after FROM users WHERE id = ?", user.id)).toEqual({ withdrawn_at: null, purge_after: null });
    expect(await afterLogin(env, user.id, "/")).not.toBe("/account/restore");
  });

  it("after 90 days, removes only what identifies the person and keeps the research data", async () => {
    const { env } = testEnv();
    const user = await seedUser(env);
    const project = await seedProject(env);
    await grantAccess(env, user, project);
    const s = snapshot();
    await ingestJob(env, user, [s]);
    await run(env.DB, "INSERT INTO user_surveys (user_id, survey_version, role, ai_tool_experience, stack_familiarity, skipped, answered_at) VALUES (?, 'v', 'mid', 'gt_1y', 'expert', 0, ?)", user.id, new Date().toISOString());
    await withdrawNow(env, user.sessionCookie);
    const { purge_after } = (await first<{ purge_after: string }>(env.DB, "SELECT purge_after FROM users WHERE id = ?", user.id))!;

    expect(await purgeWithdrawn(env.DB, new Date(Date.parse(purge_after) - 1000).toISOString())).toBe(0);
    expect(await purgeWithdrawn(env.DB, purge_after)).toBe(1);

    const u = await first<{ github_login: string; github_user_id: number; repo_key_enc: string; purged_at: string | null }>(
      env.DB,
      "SELECT github_login, github_user_id, repo_key_enc, purged_at FROM users WHERE id = ?",
      user.id,
    );
    expect(u).toMatchObject({ github_login: "", repo_key_enc: "" });
    expect(u!.github_user_id).toBeLessThan(0);
    expect(u!.purged_at).not.toBeNull();
    expect(await all(env.DB, "SELECT * FROM user_repo_access WHERE user_id = ?", user.id)).toEqual([]);
    expect(await all(env.DB, "SELECT device_name FROM api_keys WHERE user_id = ?", user.id)).toEqual([{ device_name: "" }]);
    // 研究用のデータは残る
    expect(await first(env.DB, "SELECT id FROM sessions WHERE id = ?", s.sessionId)).not.toBeNull();
    expect(await first(env.DB, "SELECT role FROM user_surveys WHERE user_id = ?", user.id)).toEqual({ role: "mid" });
    expect(await first(env.DB, "SELECT id FROM projects WHERE id = ?", project.id)).not.toBeNull();
    // もう取り消せない（もう一度ログインすると新しいアカウント）
    expect(await afterLogin(env, user.id, "/")).not.toBe("/account/restore");
    expect(await purgeWithdrawn(env.DB, new Date(Date.parse(purge_after) + 86_400_000).toISOString())).toBe(0);
  });

  it("lets a withdrawing user open only the restore page, logout and the explanations until they restore", async () => {
    const { env } = testEnv();
    const user = await seedUser(env);
    const project = await seedProject(env);
    await grantAccess(env, user, project);
    await withdrawNow(env, user.sessionCookie);
    const cookie = await seedSession(env, user.id);
    const get = (path: string) => call(env, path, { headers: { cookie }, redirect: "manual" });

    // 画面は取り消しの画面へ
    for (const path of ["/dashboard", `/p/${project.id}`, "/settings", "/repos", "/welcome", "/account/withdraw", "/cli/approve?code=ABCD-EFGH", "/github/setup?installation_id=77"]) {
      const res = await get(path);
      expect([path, res.status, res.headers.get("location")]).toEqual([path, 302, "/account/restore"]);
    }
    // 画面以外の操作は 403
    const post = await call(env, "/settings/hourly-rate", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ amount: "3000" }),
    });
    expect(post.status).toBe(403);
    // 取り消し・説明・ログアウトは開ける
    expect((await get("/account/restore")).status).toBe(200);
    expect((await get("/terms")).status).toBe(200);
    expect((await call(env, "/logout", { method: "POST", headers: { cookie }, redirect: "manual" })).status).toBe(302);

    // 取り消せば、元どおり開ける
    const cookie2 = await seedSession(env, user.id);
    await run(env.DB, "UPDATE users SET withdrawn_at = NULL, purge_after = NULL WHERE id = ?", user.id);
    const dash = await call(env, "/dashboard", { headers: { cookie: cookie2 }, redirect: "manual" });
    expect(dash.headers.get("location")).not.toBe("/account/restore");
  });

  it("rejects withdrawal without the CSRF token, and links it from the settings", async () => {
    const { env } = testEnv();
    const user = await seedUser(env);
    const forged = await call(env, "/account/withdraw", {
      method: "POST",
      headers: { cookie: user.sessionCookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ csrf: "x" }),
    });
    expect(forged.status).toBe(403);
    expect(await first(env.DB, "SELECT withdrawn_at FROM users WHERE id = ?", user.id)).toEqual({ withdrawn_at: null });
    const settings = await (await call(env, "/settings", { headers: { cookie: user.sessionCookie } })).text();
    expect(settings).toContain('href="/account/withdraw"');
  });
});

/** 退会でログインが消えた後に、もう一度ログインした状態を作る */
async function seedSession(e: Env, userId: string): Promise<string> {
  const { randomToken, sha256Hex } = await import("../src/lib/crypto.ts");
  const token = randomToken();
  const now = new Date().toISOString();
  await run(e.DB, "INSERT INTO web_sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)", await sha256Hex(token), userId, now, new Date(Date.now() + 3600_000).toISOString());
  return `dc_session=${token}`;
}
