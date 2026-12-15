import { describe, expect, it } from "vitest";
import { first } from "../src/db.ts";
import { hmacSha256Hex } from "../src/lib/crypto.ts";
import { call, seedProject, seedUser, type SeededUser, testEnv } from "./helpers.ts";

/** 運営者を1人決めた env と、キューに積まれた仕事 */
async function adminEnv() {
  const { env: base, jobs } = testEnv();
  const admin = await seedUser(base);
  const other = await seedUser(base);
  const login = (await first<{ github_login: string }>(base.DB, "SELECT github_login FROM users WHERE id = ?", admin.id))?.github_login ?? "";
  const env: Env = { ...base, ADMIN_GITHUB_USER_IDS: String(admin.githubUserId), ADMIN_GITHUB_LOGINS: login };
  return { env, jobs, admin, other };
}

const csrfOf = (u: SeededUser) => hmacSha256Hex(u.sessionCookie.replace(/^dc_session=/, ""), "csrf");

const post = (env: Env, path: string, u: SeededUser, csrf: string) =>
  call(env, path, {
    method: "POST",
    redirect: "manual",
    headers: { cookie: u.sessionCookie, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ csrf }).toString(),
  });

describe("refreshing the research data by hand", () => {
  it("queues the same work as the daily run, only for the operator with a valid form", async () => {
    const { env, jobs, admin, other } = await adminEnv();
    const project = await seedProject(env);

    // 運営者でない人には、ほかの /admin と同じく 404。CSRF がなければ 403
    expect((await post(env, "/admin/refresh", other, await csrfOf(other))).status).toBe(404);
    expect((await post(env, "/admin/refresh", admin, "wrong")).status).toBe(403);
    expect(jobs).toHaveLength(0);

    const res = await post(env, "/admin/refresh", admin, await csrfOf(admin));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/admin/research?refreshed=1");
    expect(jobs).toContainEqual(expect.objectContaining({ type: "forecast", projectId: project.id }));
    expect(jobs).toContainEqual({ type: "gamma" });
    // AI を使う仕事（WBS・対応づけ）は積まない
    expect(jobs.every((j) => j.type === "forecast" || j.type === "gamma")).toBe(true);
  });

  it("is the only write the operator pages accept", async () => {
    const { env, admin } = await adminEnv();
    for (const path of ["/admin/research", "/admin/ai-usage", "/admin/access", "/admin/refresh/x"]) {
      expect((await post(env, path, admin, await csrfOf(admin))).status).toBe(404);
    }
  });

  it("shows when the data was last counted, and that a refresh has started", async () => {
    const { env, admin } = await adminEnv();
    const get = (path: string) => call(env, path, { headers: { cookie: admin.sessionCookie } }).then((r) => r.text());
    const before = await get("/admin/research");
    expect(before).toContain("今すぐ集計する");
    expect(before).toContain("最後の集計：まだありません");
    expect(await get("/admin/research?refreshed=1")).toContain("集計を始めました");
  });
});
