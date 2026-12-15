import { describe, expect, it } from "vitest";
import { all, run } from "../src/db.ts";
import { encrypt, newId, randomToken, sha256Hex } from "../src/lib/crypto.ts";
import { call, grantAccess, ingestJob, seedProject, seedUser, snapshot, testEnv } from "./helpers.ts";

async function setup() {
  const { env } = testEnv();
  const user = await seedUser(env);
  const project = await seedProject(env, `me/mcp-${newId().slice(0, 6)}`);
  const hmac = await grantAccess(env, user, project);
  const readKey = `dc_${randomToken()}`;
  await run(env.DB, "INSERT INTO api_keys (id, user_id, device_name, key_hash, scope, created_at, paired_with) VALUES (?, ?, 'mac', ?, 'read', ?, ?)", newId(), user.id, await sha256Hex(readKey), new Date().toISOString(), user.apiKeyId);
  const v = `vm-${project.id}`;
  await run(env.DB, "INSERT INTO wbs_versions (id, project_id, created_at, docs_count, docs_bytes, open_issues_count, model_id, prompt_version, status) VALUES (?, ?, '2026-10-01T00:00:00Z', 1, 1, 0, 'm', 'p', 'ok')", v, project.id);
  for (const [i, name] of ["ログイン機能", "退会機能"].entries()) {
    await run(env.DB, "INSERT INTO wbs_features (id, wbs_version_id, project_id, ordinal, name_enc, bottomup_tokens_in, bottomup_tokens_out) VALUES (?, ?, ?, ?, ?, 0, 1000)", `${v}-${i + 1}`, v, project.id, i + 1, await encrypt(env.ENCRYPTION_KEY, name));
  }
  const post = (path: string, key: string, body: Record<string, unknown>) =>
    call(env, path, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify({ repoHmac: hmac, ...body }) });
  return { env, user, project, hmac, readKey, post, v };
}

describe("MCP backend (read key)", () => {
  it("puts a request to update the CLI at the top of the task list while this PC still records with a CLI without auto update (ADR 0033)", async () => {
    const { env, user, hmac, post } = await setup();
    // 同じ PC（鍵の名前が同じ）の読み取り用キー。送信用キーとは init のときに組で作られる
    const readKey = `dc_${randomToken()}`;
    await run(env.DB, "INSERT INTO api_keys (id, user_id, device_name, key_hash, scope, created_at, paired_with) VALUES (?, ?, 'test-mac', ?, 'read', ?, ?)", newId(), user.id, await sha256Hex(readKey), new Date().toISOString(), user.apiKeyId);
    const at = new Date().toISOString();
    await ingestJob(env, user, [snapshot({ repoHmac: hmac, startedAt: at, recordedAt: at })]);
    const tasks = async () => ((await (await post("/v1/mcp/tasks", readKey, {})).json()) as { tasks: { number: number; name: string }[] }).tasks;
    const t = await tasks();
    expect(t[0]).toEqual({ number: 0, name: "記録ツールを更新：ターミナルで npx deploycast@latest init を1回", state: "要更新" });
    expect(t[0]?.name.length).toBeLessThanOrEqual(60); // 古い CLI は名前を60文字で切る
    expect(t.slice(1).map((x) => x.number)).toEqual([1, 2]);
    // 更新した PC からのセッションが届けば出さない
    const later = new Date(Date.now() + 1000).toISOString();
    await ingestJob(env, user, [snapshot({ repoHmac: hmac, startedAt: at, recordedAt: later, cliVersion: "0.1.7" })]);
    expect((await tasks()).map((x) => x.number)).toEqual([1, 2]);
  });

  it("accepts only the read key, not the ingest key", async () => {
    const { user, post } = await setup();
    expect((await post("/v1/mcp/status", user.apiKey, {})).status).toBe(401);
    expect((await post("/v1/mcp/status", "dc_nope", {})).status).toBe(401);
  });

  it("returns status and the task list for a repository the user can see", async () => {
    const { readKey, post } = await setup();
    const s = (await (await post("/v1/mcp/status", readKey, {})).json()) as Record<string, unknown>;
    expect(s).toMatchObject({ spent: "$0.00", featuresDone: 0, featuresTotal: 2 });
    const t = (await (await post("/v1/mcp/tasks", readKey, {})).json()) as { tasks: unknown[] };
    expect(t.tasks).toEqual([
      { number: 1, name: "ログイン機能", state: "todo" },
      { number: 2, name: "退会機能", state: "todo" },
    ]);
  });

  it("rejects repositories the user cannot see", async () => {
    const { env, readKey } = await setup();
    const res = await call(env, "/v1/mcp/status", { method: "POST", headers: { authorization: `Bearer ${readKey}`, "content-type": "application/json" }, body: JSON.stringify({ repoHmac: "a".repeat(64) }) });
    expect(res.status).toBe(404);
  });

  it("does not show another user's repository, even with that user's real repoHmac", async () => {
    const { env, readKey } = await setup();
    const other = await setup();
    const res = await call(env, "/v1/mcp/tasks", { method: "POST", headers: { authorization: `Bearer ${readKey}`, "content-type": "application/json" }, body: JSON.stringify({ repoHmac: other.hmac }) });
    expect(res.status).toBe(404);
    // その人のキーなら見られる（照合用の値が正しいことの確認）
    expect((await other.post("/v1/mcp/tasks", other.readKey, {})).status).toBe(200);
  });

  it("records self-estimates and completion, and the board shows the task as done by the agent", async () => {
    const { env, readKey, post, v } = await setup();
    expect((await post("/v1/mcp/declare", readKey, { feature: 1, selfEstimateMinutes: 90, selfEstimateTokens: 400000 })).status).toBe(200);
    expect((await post("/v1/mcp/complete", readKey, { feature: 1, taskType: "feature", domain: "auth" })).status).toBe(200);
    expect((await post("/v1/mcp/complete", readKey, { feature: 9 })).status).toBe(404);
    expect((await post("/v1/mcp/complete", readKey, { feature: 1, domain: "not-a-domain" })).status).toBe(400);
    const rows = await all(env.DB, "SELECT kind, self_minutes, self_tokens, task_type, domain, had_activity FROM agent_reports WHERE feature_id = ? ORDER BY id", `${v}-1`);
    expect(rows).toEqual([
      { kind: "declare", self_minutes: 90, self_tokens: 400000, task_type: null, domain: null, had_activity: 0 },
      { kind: "complete", self_minutes: null, self_tokens: null, task_type: "feature", domain: "auth", had_activity: 0 },
    ]);
    // 完了の申告だけでは確定しない（その機能のコミットが push されたら完了。ADR 0019 §5）
    const t = (await (await post("/v1/mcp/tasks", readKey, {})).json()) as { tasks: { number: number; state: string }[] };
    expect(t.tasks.find((x) => x.number === 1)?.state).toBe("doing");
  });

  it("splits a chat between the features the agent declared, and confirms completion once the commit is pushed (ADR 0019)", async () => {
    const { env, user, project, hmac, readKey, post, v } = await setup();
    const sha = "a".repeat(40);
    const turn = (index: number, tokens: number) => ({
      index,
      startedAt: `2026-10-07T10:0${index}:00.000Z`,
      endedAt: `2026-10-07T10:0${index}:30.000Z`,
      usage: { inputTokens: 0, outputTokens: tokens, cacheReadTokens: 0, cacheWriteTokens: 0, requests: 1, maxContextTokens: 0, subagentRequests: 0, subagentTokens: 0 },
    });
    await ingestJob(env, user, [
      snapshot({
        sessionId: "chat-1",
        repoHmac: hmac,
        commits: [sha],
        // ターン0は申告の前（最初に申告した機能1）、ターン1は機能1、ターン2・3は機能2
        turns: [turn(0, 100), turn(1, 100), turn(2, 100), turn(3, 100)],
        featureMarks: [
          { turnIndex: 1, feature: 1, kind: "declare", at: "2026-10-07T10:01:10.000Z" },
          { turnIndex: 1, feature: 1, kind: "complete", at: "2026-10-07T10:01:20.000Z" },
          { turnIndex: 2, feature: 2, kind: "declare", at: "2026-10-07T10:02:10.000Z" },
          { turnIndex: 3, feature: 9, kind: "declare", at: "2026-10-07T10:03:10.000Z" },
        ],
      }),
    ]);
    const marks = await all(env.DB, "SELECT turn_index, feature_ordinal, feature_id, kind FROM session_feature_marks WHERE session_id = 'chat-1' ORDER BY idx");
    expect(marks).toEqual([
      { turn_index: 1, feature_ordinal: 1, feature_id: `${v}-1`, kind: "declare" },
      { turn_index: 1, feature_ordinal: 1, feature_id: `${v}-1`, kind: "complete" },
      { turn_index: 2, feature_ordinal: 2, feature_id: `${v}-2`, kind: "declare" },
      // 一覧にない番号は機能に結びつけない
      { turn_index: 3, feature_ordinal: 9, feature_id: null, kind: "declare" },
    ]);

    const { computeDashboard } = await import("../src/domain/dashboard-data.ts");
    const row = { id: project.id, full_name: project.fullName, installation_id: 1 };
    let d = await computeDashboard(env.DB, row, "2026-10-07T12:00:00.000Z");
    const cost = (n: number) => d.tasks.find((x) => x.number === n)?.costMicro;
    // 1,000,000 出力トークン（Opus）を、ターンのトークンで半分ずつ（機能1：ターン0・1、機能2：ターン2・3）
    expect(cost(1)).toBe(cost(2));
    expect((cost(1) ?? 0) + (cost(2) ?? 0)).toBe(d.spentMicro);
    expect(d.unlinked.sessions).toBe(0);
    expect(d.tasks.find((x) => x.number === 1)?.state).toBe("doing");

    await run(env.DB, "INSERT INTO commit_refs (project_id, sha, pushed_at) VALUES (?, ?, '2026-10-07T11:00:00.000Z')", project.id, sha);
    d = await computeDashboard(env.DB, row, "2026-10-07T12:00:00.000Z");
    expect(d.tasks.find((x) => x.number === 1)).toMatchObject({ state: "done", stateSource: "agent", closedAt: "2026-10-07T11:00:00.000Z" });
    expect(d.tasks.find((x) => x.number === 2)?.state).toBe("doing");

    // 完了のあとに別のチャットがその機能を申告したら、作業中に戻す
    await ingestJob(env, user, [
      snapshot({
        sessionId: "chat-2",
        repoHmac: hmac,
        startedAt: "2026-10-07T13:00:00.000Z",
        featureMarks: [{ turnIndex: 0, feature: 1, kind: "declare", at: "2026-10-07T13:00:10.000Z" }],
      }),
    ]);
    const t = (await (await post("/v1/mcp/tasks", readKey, {})).json()) as { tasks: { number: number; state: string }[] };
    expect(t.tasks.find((x) => x.number === 1)?.state).toBe("doing");
  });
});
