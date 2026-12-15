import { afterEach, describe, expect, it, vi } from "vitest";
import { all, run } from "../src/db.ts";
import { isSlackWebhook, postPrComment, saveNotifySettings, sendWeeklySummaries, setPrComment, weekStart, weeklySummaryText } from "../src/domain/notify.ts";
import { encrypt } from "../src/lib/crypto.ts";
import { grantAccess, seedProject, seedUser, testEnv, testPrivateKeyPem } from "./helpers.ts";

afterEach(() => vi.restoreAllMocks());

const MONDAY = "2026-10-12T01:00:00.000Z";
const SLACK = "https://hooks.slack.com/services/T000/B000/XXXXXXXXXXXX";

async function session(env: Env, user: { id: string; apiKeyId: string }, projectId: string, id: string, at: string, costMicro: number, extra: { branch?: string } = {}) {
  await run(
    env.DB,
    `INSERT INTO sessions (id, user_id, api_key_id, project_id, tool_name, tool_version, model_id, started_at, branch, files_changed, lines_added, lines_deleted,
       tool_calls, tool_errors, user_turns, usage_status, cost_microusd_equiv, active_seconds, idle_threshold_seconds, failure_count, recorded_at, received_at)
     VALUES (?, ?, ?, ?, 'claude-code', '1', 'claude-opus-5-5', ?, ?, 0, 0, 0, 0, 0, 1, 'ok', ?, 1800, 300, 0, ?, ?)`,
    id, user.id, user.apiKeyId, projectId, at, extra.branch ?? null, costMicro, at, at,
  );
  await run(env.DB, "INSERT INTO session_usage (session_id, model_id, speed, tokens_in, tokens_out, tokens_cache_read, tokens_cache_write_5m, tokens_cache_write_1h, requests, cost_microusd) VALUES (?, 'claude-opus-5-5', 'standard', 0, 1000, 0, 0, 0, 1, ?)", id, costMicro);
}

describe("weekly summary (Slack)", () => {
  it("accepts only Slack incoming webhooks", async () => {
    const { env } = testEnv();
    const u = await seedUser(env);
    expect(isSlackWebhook(SLACK)).toBe(true);
    expect(isSlackWebhook("https://example.com/hook")).toBe(false);
    expect(isSlackWebhook("http://hooks.slack.com/services/T/B/X")).toBe(false);
    expect(await saveNotifySettings(env, u.id, { slackUrl: "https://evil.example/services/x", weekly: true }, MONDAY)).toBe("invalid_url");
  });

  it("sends this week's numbers once on Monday, without feature names", async () => {
    const { env } = testEnv();
    const owner = await seedUser(env);
    const p = await seedProject(env, "me/weekly-app");
    await grantAccess(env, owner, p);
    await run(env.DB, "INSERT INTO wbs_versions (id, project_id, created_at, docs_count, docs_bytes, open_issues_count, model_id, prompt_version, status) VALUES (?, ?, '2026-10-01T00:00:00Z', 1, 1, 0, 'm', 'p', 'ok')", `vw-${p.id}`, p.id);
    await run(env.DB, "INSERT INTO wbs_features (id, wbs_version_id, project_id, ordinal, name_enc, bottomup_tokens_in, bottomup_tokens_out) VALUES (?, ?, ?, 1, ?, 0, 1000)", `fw-${p.id}`, `vw-${p.id}`, p.id, await encrypt(env.ENCRYPTION_KEY, "秘密の機能名"));
    await session(env, owner, p.id, `sw1-${p.id}`, "2026-10-09T00:00:00.000Z", 2_500_000);
    await session(env, owner, p.id, `sw0-${p.id}`, "2026-09-20T00:00:00.000Z", 1_000_000);
    expect(await saveNotifySettings(env, owner.id, { slackUrl: SLACK, weekly: true }, MONDAY)).toBe("ok");

    const text = await weeklySummaryText(env, owner.id, MONDAY);
    expect(text).toContain("me/weekly-app：今週 $2.50（合計 $3.50）");
    expect(text).not.toContain("秘密の機能名");
    // 自動更新のない古い CLI の PC があれば、1回だけの更新をお願いする（ADR 0033）
    expect(text).toContain("npx deploycast@latest init");
    await run(env.DB, "UPDATE sessions SET cli_version = '0.1.7'");
    expect(await weeklySummaryText(env, owner.id, MONDAY)).not.toContain("npx deploycast@latest init");

    const posts: { url: string; body: string }[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      posts.push({ url: String(input), body: String(init?.body) });
      return new Response("ok");
    });
    expect(await sendWeeklySummaries(env, "2026-10-13T01:00:00.000Z")).toBe(0); // 火曜日は送らない
    expect(await sendWeeklySummaries(env, MONDAY)).toBe(1);
    expect(await sendWeeklySummaries(env, MONDAY)).toBe(0); // 同じ週に2回送らない
    expect(posts).toHaveLength(1);
    expect(posts[0]?.url).toBe(SLACK);
    expect(weekStart(MONDAY)).toBe("2026-10-12");
    expect(weekStart("2026-10-18T23:00:00Z")).toBe("2026-10-12");
  });
});

describe("cost comment on merged PRs", () => {
  async function setup(on: boolean) {
    const { env: base } = testEnv();
    const env = { ...base, GITHUB_APP_PRIVATE_KEY: await testPrivateKeyPem() };
    const owner = await seedUser(env);
    const p = await seedProject(env, "me/pr-app");
    await run(env.DB, "INSERT INTO pull_requests (project_id, number, github_pr_id, state, head_ref, opened_at, updated_at) VALUES (?, 7, 7007, 'merged', 'feat/login', '2026-10-01T00:00:00Z', '2026-10-02T00:00:00Z')", p.id);
    await session(env, owner, p.id, `sp1-${p.id}`, "2026-10-01T10:00:00.000Z", 1_230_000, { branch: "feat/login" });
    await setPrComment(env.DB, p.id, owner.id, on, MONDAY);
    const github: { url: string; body: string }[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes("/access_tokens")) return Response.json({ token: "ghs_x", expires_at: "2099-01-01T00:00:00Z" });
      github.push({ url, body: String(init?.body) });
      return Response.json({ id: 99 }, { status: 201 });
    });
    return { env, p, github };
  }

  it("does nothing unless the repository turned it on", async () => {
    const { env, p, github } = await setup(false);
    expect(await postPrComment(env, p.id, 7, MONDAY)).toBe("skipped");
    expect(github).toEqual([]);
  });

  it("comments once with the PR's AI cost when turned on", async () => {
    const { env, p, github } = await setup(true);
    expect(await postPrComment(env, p.id, 7, MONDAY)).toBe("posted");
    expect(await postPrComment(env, p.id, 7, MONDAY)).toBe("skipped");
    expect(github).toHaveLength(1);
    expect(github[0]?.url).toContain("/repos/me/pr-app/issues/7/comments");
    expect(JSON.parse(github[0]?.body ?? "{}").body).toContain("**$1.23**");
    expect(await all(env.DB, "SELECT status, comment_id FROM pr_comments WHERE project_id = ?", p.id)).toEqual([{ status: "posted", comment_id: 99 }]);
  });
});
