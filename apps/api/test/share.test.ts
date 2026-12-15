import { afterEach, describe, expect, it, vi } from "vitest";
import { run } from "../src/db.ts";
import { encrypt } from "../src/lib/crypto.ts";
import { call, grantAccess, seedProject, seedUser, testEnv } from "./helpers.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

async function csrf(e: Env, cookie: string): Promise<string> {
  const html = await (await call(e, "/settings", { headers: { cookie } })).text();
  return /name="csrf" value="([^"]+)"/.exec(html)?.[1] ?? "";
}

async function setup() {
  const { env } = testEnv();
  vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("[]", { status: 200 }));
  const owner = await seedUser(env);
  const stranger = await seedUser(env);
  const project = await seedProject(env, "me/shared-app");
  await grantAccess(env, owner, project);
  const v = `vs-${project.id}`;
  await run(env.DB, "INSERT INTO wbs_versions (id, project_id, created_at, docs_count, docs_bytes, open_issues_count, model_id, prompt_version, status) VALUES (?, ?, '2026-10-01T00:00:00Z', 1, 1, 0, 'm', 'p', 'ok')", v, project.id);
  await run(
    env.DB,
    "INSERT INTO wbs_features (id, wbs_version_id, project_id, ordinal, name_enc, bottomup_tokens_in, bottomup_tokens_out, user_state, user_state_at) VALUES (?, ?, ?, 1, ?, 0, 1000, 'done', '2026-10-02T00:00:00Z')",
    `${v}-1`,
    v,
    project.id,
    await encrypt(env.ENCRYPTION_KEY, "ログイン機能"),
  );
  await run(env.DB, "INSERT INTO wbs_features (id, wbs_version_id, project_id, ordinal, name_enc, bottomup_tokens_in, bottomup_tokens_out) VALUES (?, ?, ?, 2, ?, 0, 1000)", `${v}-2`, v, project.id, await encrypt(env.ENCRYPTION_KEY, "退会機能"));
  return { env, owner, stranger, project };
}

async function createLink(env: Env, cookie: string, projectId: string, hideCost: boolean): Promise<string> {
  const body = new URLSearchParams({ csrf: await csrf(env, cookie), ...(hideCost ? { hide_cost: "1" } : {}) });
  const res = await call(env, `/p/${projectId}/share`, { method: "POST", headers: { cookie, "content-type": "application/x-www-form-urlencoded" }, body, redirect: "manual" });
  expect(res.status).toBe(303);
  const page = await (await call(env, `/p/${projectId}/share`, { headers: { cookie } })).text();
  const urls = [...page.matchAll(/\/s\/([A-Za-z0-9_-]{20,64})/g)].map((m) => m[1] ?? "");
  return urls[0] ?? "";
}

describe("read-only share links", () => {
  it("lets anyone with the link see progress without logging in, until it is revoked", async () => {
    const { env, owner, project } = await setup();
    const token = await createLink(env, owner.sessionCookie, project.id, false);
    expect(token.length).toBeGreaterThan(20);

    const res = await call(env, `/s/${token}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("x-robots-tag")).toContain("noindex");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    const html = await res.text();
    expect(html).toContain("me/shared-app・閲覧専用");
    expect(html).toContain("ログイン機能");
    expect(html).toContain("退会機能");
    expect(html).not.toContain("完了にする"); // 操作のボタンは出さない
    expect(html).not.toContain('name="csrf"');

    // 失効させると見られない
    const page = await (await call(env, `/p/${project.id}/share`, { headers: { cookie: owner.sessionCookie } })).text();
    const id = /\/share\/([0-9a-f-]{36})\/revoke/.exec(page)?.[1] ?? "";
    const body = new URLSearchParams({ csrf: await csrf(env, owner.sessionCookie) });
    await call(env, `/p/${project.id}/share/${id}/revoke`, { method: "POST", headers: { cookie: owner.sessionCookie, "content-type": "application/x-www-form-urlencoded" }, body, redirect: "manual" });
    expect((await call(env, `/s/${token}`)).status).toBe(404);
  });

  it("hides every amount when the link is made with the hide-cost option", async () => {
    const { env, owner, project } = await setup();
    await run(env.DB, `INSERT INTO sessions (id, user_id, api_key_id, project_id, tool_name, tool_version, model_id, started_at, files_changed, lines_added, lines_deleted,
       tool_calls, tool_errors, user_turns, usage_status, cost_microusd_equiv, active_seconds, idle_threshold_seconds, failure_count, recorded_at, received_at)
     VALUES (?, ?, ?, ?, 'claude-code', '1', 'claude-opus-5-5', '2026-10-05T00:00:00Z', 0, 0, 0, 0, 0, 1, 'ok', 12340000, 60, 300, 0, '2026-10-05T00:00:00Z', '2026-10-05T00:00:00Z')`, `ss-${project.id}`, owner.id, owner.apiKeyId, project.id);
    const token = await createLink(env, owner.sessionCookie, project.id, true);
    const html = await (await call(env, `/s/${token}`)).text();
    expect(html).toContain("全体の50%が終わりました");
    expect(html).not.toMatch(/[$¥]\d/);
  });

  it("is managed only by people who can see the project, and unknown links are 404", async () => {
    const { env, stranger, project } = await setup();
    expect((await call(env, `/p/${project.id}/share`, { headers: { cookie: stranger.sessionCookie } })).status).toBe(404);
    expect((await call(env, "/s/not-a-real-token-xxxxxxxxxxxx")).status).toBe(404);
    expect((await call(env, "/s/x")).status).toBe(404);
  });
});
