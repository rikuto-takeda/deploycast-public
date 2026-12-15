import { describe, expect, it } from "vitest";
import { all, first, run } from "../src/db.ts";
import { purgeWithdrawn } from "../src/domain/withdrawal.ts";
import { hmacSha256Hex } from "../src/lib/crypto.ts";
import { call, seedUser, type SeededUser, testEnv } from "./helpers.ts";

const csrfOf = (u: SeededUser) => hmacSha256Hex(u.sessionCookie.replace(/^dc_session=/, ""), "csrf");

const post = (env: Env, path: string, u: SeededUser, body: Record<string, string>) =>
  call(env, path, {
    method: "POST",
    redirect: "manual",
    headers: { cookie: u.sessionCookie, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body).toString(),
  });

describe("inquiries", () => {
  it("shows the contact link only to signed-in people and needs a login to open the form", async () => {
    const { env } = testEnv();
    const user = await seedUser(env);
    expect(await (await call(env, "/settings", { headers: { cookie: user.sessionCookie } })).text()).toContain('href="/contact"');
    expect(await (await call(env, "/")).text()).not.toContain('href="/contact"');
    const res = await call(env, "/contact", { redirect: "manual" });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain("/login");
  });

  it("stores a valid inquiry with the page it came from, and rejects bad or too many ones", async () => {
    const { env } = testEnv();
    const user = await seedUser(env);
    const form = await (await call(env, "/contact", { headers: { cookie: user.sessionCookie, referer: "http://localhost:8787/p/abc/tasks?x=1" } })).text();
    expect(form).toContain('name="page" value="/p/abc/tasks"');
    for (const label of ["バグ", "実装してほしい機能", "困っていること", "その他"]) expect(form).toContain(label);

    const csrf = await csrfOf(user);
    expect((await post(env, "/contact", user, { csrf: "wrong", category: "bug", body: "x" })).status).toBe(403);
    expect((await post(env, "/contact", user, { csrf, category: "nope", body: "x" })).status).toBe(400);
    expect((await post(env, "/contact", user, { csrf, category: "bug", body: "   " })).status).toBe(400);
    expect((await post(env, "/contact", user, { csrf, category: "bug", body: "あ".repeat(4001) })).status).toBe(400);

    const ok = await post(env, "/contact", user, { csrf, category: "bug", body: "タスクの画面で\n並べ替えが効かない", page: "/p/abc/tasks" });
    expect(ok.status).toBe(303);
    expect(ok.headers.get("location")).toBe("/contact?sent=1");
    expect(await first(env.DB, "SELECT category, body, page_path FROM inquiries WHERE user_id = ?", user.id)).toEqual({
      category: "bug",
      body: "タスクの画面で\n並べ替えが効かない",
      page_path: "/p/abc/tasks",
    });

    // 1日10件まで
    for (let i = 0; i < 9; i++) await post(env, "/contact", user, { csrf, category: "other", body: `#${i}` });
    expect((await post(env, "/contact", user, { csrf, category: "other", body: "11件目" })).status).toBe(429);
    expect(await all(env.DB, "SELECT id FROM inquiries WHERE user_id = ?", user.id)).toHaveLength(10);
  });

  it("is readable only by the operator, who can mark it handled, and is deleted with the account", async () => {
    const { env: base } = testEnv();
    const admin = await seedUser(base);
    const user = await seedUser(base);
    const login = (await first<{ github_login: string }>(base.DB, "SELECT github_login FROM users WHERE id = ?", admin.id))?.github_login ?? "";
    const env: Env = { ...base, ADMIN_GITHUB_USER_IDS: String(admin.githubUserId), ADMIN_GITHUB_LOGINS: login };
    await post(env, "/contact", user, { csrf: await csrfOf(user), category: "feature", body: "CSV で書き出したい" });
    const id = (await first<{ id: string }>(env.DB, "SELECT id FROM inquiries WHERE user_id = ?", user.id))!.id;

    // 運営者でない人には、画面も操作も 404
    expect((await call(env, "/admin/inquiries", { headers: { cookie: user.sessionCookie } })).status).toBe(404);
    expect((await post(env, "/admin/inquiries/handled", user, { csrf: await csrfOf(user), id, handled: "1" })).status).toBe(404);

    const page = await (await call(env, "/admin/inquiries", { headers: { cookie: admin.sessionCookie } })).text();
    expect(page).toContain("CSV で書き出したい");
    expect(page).toContain("実装してほしい機能");
    // 同じファイルの前のテストの分も残っているので、件数は数えない
    expect(page).toMatch(/未対応 \d+件/);

    expect((await post(env, "/admin/inquiries/handled", admin, { csrf: "wrong", id, handled: "1" })).status).toBe(403);
    expect((await post(env, "/admin/inquiries/handled", admin, { csrf: await csrfOf(admin), id, handled: "1" })).status).toBe(303);
    expect((await first<{ handled_at: string | null }>(env.DB, "SELECT handled_at FROM inquiries WHERE id = ?", id))?.handled_at).not.toBeNull();

    // 退会から90日たって消すとき、問い合わせも消す
    await run(env.DB, "UPDATE users SET withdrawn_at = ?, purge_after = ? WHERE id = ?", "2026-01-01T00:00:00.000Z", "2026-04-01T00:00:00.000Z", user.id);
    await purgeWithdrawn(env.DB, "2026-04-02T00:00:00.000Z");
    expect(await all(env.DB, "SELECT id FROM inquiries WHERE user_id = ?", user.id)).toHaveLength(0);
  });
});
