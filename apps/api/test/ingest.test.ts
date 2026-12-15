import type { SessionSnapshot } from "@deploycast/shared";
import { describe, expect, it } from "vitest";
import { all, first, run } from "../src/db.ts";
import type { Job } from "../src/queue/messages.ts";
import { call, grantAccess, ingestJob, seedProject, seedUser, snapshot, testEnv } from "./helpers.ts";

function post(e: Env, key: string | null, body: unknown) {
  return call(e, "/v1/ingest", {
    method: "POST",
    headers: { "content-type": "application/json", ...(key === null ? {} : { authorization: `Bearer ${key}` }) },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("POST /v1/ingest", () => {
  it("rejects requests without a valid key", async () => {
    const { env } = testEnv();
    expect((await post(env, null, {})).status).toBe(401);
    expect((await post(env, "dc_nope", { schemaVersion: 1, sessions: [snapshot()] })).status).toBe(401);
  });

  it("rejects revoked and read-scope keys", async () => {
    const { env } = testEnv();
    const user = await seedUser(env);
    await run(env.DB, "UPDATE api_keys SET scope = 'read' WHERE id = ?", user.apiKeyId);
    expect((await post(env, user.apiKey, { schemaVersion: 1, sessions: [snapshot()] })).status).toBe(401);
    await run(env.DB, "UPDATE api_keys SET scope = 'ingest', revoked_at = ? WHERE id = ?", new Date().toISOString(), user.apiKeyId);
    expect((await post(env, user.apiKey, { schemaVersion: 1, sessions: [snapshot()] })).status).toBe(401);
  });

  it("rejects invalid payloads", async () => {
    const { env, jobs } = testEnv();
    const user = await seedUser(env);
    expect((await post(env, user.apiKey, "not json")).status).toBe(400);
    expect((await post(env, user.apiKey, { schemaVersion: 1, sessions: [snapshot({ toolCalls: -1 })] })).status).toBe(400);
    expect((await post(env, user.apiKey, { schemaVersion: 9, sessions: [snapshot()] })).status).toBe(400);
    expect(jobs).toHaveLength(0);
  });

  it("accepts the current (4) and the previous (1, 2, 3) schema versions", async () => {
    const { env, jobs } = testEnv();
    const user = await seedUser(env);
    expect((await post(env, user.apiKey, { schemaVersion: 1, sessions: [snapshot()] })).status).toBe(202);
    expect((await post(env, user.apiKey, { schemaVersion: 2, sessions: [snapshot()] })).status).toBe(202);
    expect((await post(env, user.apiKey, { schemaVersion: 3, sessions: [snapshot()] })).status).toBe(202);
    expect((await post(env, user.apiKey, { schemaVersion: 4, sessions: [snapshot()] })).status).toBe(202);
    expect(jobs).toHaveLength(4);
  });

  it("stores validated data in R2, queues a job and answers 202", async () => {
    const { env, jobs } = testEnv();
    const user = await seedUser(env);
    const s = snapshot();
    const res = await post(env, user.apiKey, { schemaVersion: 1, sessions: [{ ...s, lastAssistantMessage: "SECRET" }] });
    expect(res.status).toBe(202);
    expect(jobs).toEqual([expect.objectContaining({ type: "ingest", userId: user.id, apiKeyId: user.apiKeyId })]);
    const job = jobs[0] as Extract<Job, { type: "ingest" }>;
    expect(job.r2Keys).toHaveLength(1);
    const stored = await (await env.RAW.get(job.r2Keys[0] ?? ""))?.text();
    expect(stored).toContain(s.sessionId);
    expect(stored).not.toContain("SECRET");
    const key = await first<{ last_used_at: string | null }>(env.DB, "SELECT last_used_at FROM api_keys WHERE id = ?", user.apiKeyId);
    expect(key?.last_used_at).not.toBeNull();
  });
});

interface SessionRow {
  project_id: string | null;
  tokens_out: number | null;
  cost_microusd_equiv: number | null;
  usage_status: string;
  active_seconds: number;
  recorded_at: string;
  branch: string | null;
}

const getSession = (e: Env, id: string) => first<SessionRow>(e.DB, "SELECT * FROM sessions WHERE id = ?", id);

describe("raw data in R2", () => {
  it("keeps only the latest snapshot per session and skips late older ones", async () => {
    const { env, jobs } = testEnv();
    const user = await seedUser(env);
    const first1 = snapshot({ recordedAt: "2026-10-07T10:01:00.000Z", toolCalls: 1 });
    const later = { ...first1, recordedAt: "2026-10-07T10:05:00.000Z", toolCalls: 5 };
    const send = (s: unknown) => post(env, user.apiKey, { schemaVersion: 1, sessions: [s] });
    await send(first1);
    await send(later);
    await send(first1); // 再送で古いものが後から届いた
    expect(jobs).toHaveLength(2);
    const listed = await env.RAW.list({ prefix: `sessions/${user.id}/` });
    expect(listed.objects).toHaveLength(1);
    const stored = (await (await env.RAW.get(listed.objects[0]?.key ?? ""))?.json()) as { toolCalls: number };
    expect(stored.toolCalls).toBe(5);
  });
  it("queues the same snapshot again when it is resent (the earlier queue send may have failed), and D1 saves it only once", async () => {
    const { env, jobs } = testEnv();
    const user = await seedUser(env);
    const s = snapshot({ recordedAt: "2026-10-07T10:01:00.000Z", toolCalls: 3 });
    const send = () => post(env, user.apiKey, { schemaVersion: 1, sessions: [s] });
    expect((await send()).status).toBe(202);
    jobs.length = 0; // 1回目はキューへの送信に失敗したことにする
    expect((await send()).status).toBe(202);
    expect(jobs).toHaveLength(1);
    await ingestJob(env, user, [s]);
    await ingestJob(env, user, [s]);
    expect((await all(env.DB, "SELECT id FROM sessions WHERE id = ?", s.sessionId)).length).toBe(1);
  });
});

describe("ingest job", () => {
  it("saves the session with cost, active time and a branch link", async () => {
    const { env } = testEnv();
    const user = await seedUser(env);
    const project = await seedProject(env);
    const hmac = await grantAccess(env, user, project);
    const s = snapshot({ repoHmac: hmac, branch: "12-fix-login" });
    await ingestJob(env, user, [s]);

    const row = await getSession(env, s.sessionId);
    expect(row).toMatchObject({
      project_id: project.id,
      tokens_out: 1_000_000,
      cost_microusd_equiv: 20_000_000, // Opus 5.5 出力 $20/MTok
      usage_status: "ok",
      active_seconds: 240,
    });
    const link = await first(env.DB, "SELECT issue_number, method, confidence FROM session_links WHERE session_id = ?", s.sessionId);
    expect(link).toEqual({ issue_number: 12, method: "branch", confidence: "high" });
    const turns = await all(env.DB, "SELECT * FROM session_turns WHERE session_id = ?", s.sessionId);
    expect(turns).toHaveLength(1);
  });

  it("keeps when the recorder started watching and turns counted from the conversation log (ADR 0034)", async () => {
    const { env } = testEnv();
    const user = await seedUser(env);
    const turns = [
      { index: 0, startedAt: "2026-10-01T09:00:00.000Z", endedAt: "2026-10-01T09:02:00.000Z", source: "transcript" as const },
      { index: 1, startedAt: "2026-10-07T10:00:00.000Z", endedAt: null, toolCalls: 2, source: "hooks" as const },
    ];
    const s = snapshot({ startedAt: "2026-10-01T09:00:00.000Z", observedFrom: "2026-10-07T10:00:00.000Z", turns, recordedAt: "2026-10-07T10:05:00.000Z" });
    await ingestJob(env, user, [s]);
    expect(await first(env.DB, "SELECT started_at, observed_from FROM sessions WHERE id = ?", s.sessionId)).toEqual({
      started_at: "2026-10-01T09:00:00.000Z",
      observed_from: "2026-10-07T10:00:00.000Z",
    });
    expect(await all(env.DB, "SELECT turn_index, source, tool_calls FROM session_turns WHERE session_id = ? ORDER BY turn_index", s.sessionId)).toEqual([
      { turn_index: 0, source: "transcript", tool_calls: null },
      { turn_index: 1, source: "hooks", tool_calls: 2 },
    ]);
    // 後の送信の見始めた時刻が遅くても、早いほうを残す。古い CLI の送信（項目なし）でも消さない
    await ingestJob(env, user, [{ ...s, observedFrom: "2026-10-08T00:00:00.000Z", recordedAt: "2026-10-08T00:00:00.000Z" }]);
    const { observedFrom: _o, ...old } = s;
    await ingestJob(env, user, [{ ...old, recordedAt: "2026-10-09T00:00:00.000Z" }]);
    expect((await first<{ observed_from: string }>(env.DB, "SELECT observed_from FROM sessions WHERE id = ?", s.sessionId))?.observed_from).toBe("2026-10-07T10:00:00.000Z");
  });

  it("stores per-turn signals and usage, and NULL (not zero) for turns from older CLIs", async () => {
    const { env } = testEnv();
    const user = await seedUser(env);
    const v2 = {
      index: 0,
      startedAt: "2026-10-07T10:00:00.000Z",
      endedAt: null,
      permissionMode: "acceptEdits",
      interrupted: true,
      toolCalls: 3,
      toolErrors: 1,
      toolsNotCompleted: 1,
      permissionAsks: 2,
      autoDenials: 0,
      usage: {
        inputTokens: 10,
        outputTokens: 20,
        cacheReadTokens: 300,
        cacheWriteTokens: 40,
        requests: 2,
        maxContextTokens: 200,
        subagentRequests: 1,
        subagentTokens: 50,
      },
    };
    const v1 = { index: 1, startedAt: "2026-10-07T10:02:00.000Z", endedAt: "2026-10-07T10:04:00.000Z" };
    const s = snapshot({ turns: [v2, v1] });
    await ingestJob(env, user, [s]);

    const rows = await all(
      env.DB,
      `SELECT turn_index, permission_mode, interrupted, tool_calls, tool_errors, tools_not_completed, permission_asks,
         auto_denials, tokens_in, tokens_out, tokens_cache_read, tokens_cache_write, requests, max_context_tokens,
         subagent_requests, subagent_tokens
       FROM session_turns WHERE session_id = ? ORDER BY turn_index`,
      s.sessionId,
    );
    expect(rows).toEqual([
      {
        turn_index: 0,
        permission_mode: "acceptEdits",
        interrupted: 1,
        tool_calls: 3,
        tool_errors: 1,
        tools_not_completed: 1,
        permission_asks: 2,
        auto_denials: 0,
        tokens_in: 10,
        tokens_out: 20,
        tokens_cache_read: 300,
        tokens_cache_write: 40,
        requests: 2,
        max_context_tokens: 200,
        subagent_requests: 1,
        subagent_tokens: 50,
      },
      {
        turn_index: 1,
        permission_mode: null,
        interrupted: null,
        tool_calls: null,
        tool_errors: null,
        tools_not_completed: null,
        permission_asks: null,
        auto_denials: null,
        tokens_in: null,
        tokens_out: null,
        tokens_cache_read: null,
        tokens_cache_write: null,
        requests: null,
        max_context_tokens: null,
        subagent_requests: null,
        subagent_tokens: null,
      },
    ]);
  });

  it("stores per-turn modes and commands, and never stores custom command names or arguments", async () => {
    const { env } = testEnv();
    const user = await seedUser(env);
    const base = { startedAt: "2026-10-07T10:00:00.000Z", endedAt: "2026-10-07T10:01:00.000Z" };
    const usage = { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, requests: 3, maxContextTokens: 1, subagentRequests: 0, subagentTokens: 0 };
    const turns = [
      { ...base, index: 0, command: "goal", commandArg: "text", planMode: false, goalActive: true, continuations: 4, usage: { ...usage, fastRequests: 2 } },
      { ...base, index: 1, command: "plan", commandArg: null, planMode: true, goalActive: false, continuations: 0 },
      // 古い・壊れた CLI が自作のコマンドの名前や引数の文章を送ってきても、保存しない
      { ...base, index: 2, command: "acme-secret-deploy", commandArg: "make the tests pass", planMode: false, goalActive: false, continuations: 0 },
      { ...base, index: 3 },
    ];
    const s = snapshot({ sessionId: "s-modes", turns } as unknown as Partial<SessionSnapshot>);
    await ingestJob(env, user, [s]);
    const rows = await all(
      env.DB,
      "SELECT turn_index, command, command_arg, plan_mode, goal_active, continuations, fast_requests FROM session_turns WHERE session_id = ? ORDER BY turn_index",
      "s-modes",
    );
    expect(rows).toEqual([
      { turn_index: 0, command: "goal", command_arg: "text", plan_mode: 0, goal_active: 1, continuations: 4, fast_requests: 2 },
      { turn_index: 1, command: "plan", command_arg: null, plan_mode: 1, goal_active: 0, continuations: 0, fast_requests: null },
      { turn_index: 2, command: "custom", command_arg: "text", plan_mode: 0, goal_active: 0, continuations: 0, fast_requests: null },
      { turn_index: 3, command: null, command_arg: null, plan_mode: null, goal_active: null, continuations: null, fast_requests: null },
    ]);
  });

  it("stores NULL, not zero, when the transcript could not be parsed", async () => {
    const { env } = testEnv();
    const user = await seedUser(env);
    const s = snapshot({ usageStatus: "parse_failed", usage: [] });
    await ingestJob(env, user, [s]);
    expect(await getSession(env, s.sessionId)).toMatchObject({ tokens_out: null, cost_microusd_equiv: null, usage_status: "parse_failed" });
  });

  it("keeps usage that was read earlier when a later snapshot could not read the transcript", async () => {
    const { env } = testEnv();
    const user = await seedUser(env);
    const turn = {
      index: 0,
      startedAt: "2026-10-07T10:00:00.000Z",
      endedAt: "2026-10-07T10:04:00.000Z",
      usage: { inputTokens: 10, outputTokens: 20, cacheReadTokens: 30, cacheWriteTokens: 40, requests: 2, maxContextTokens: 100, subagentRequests: 0, subagentTokens: 0 },
    };
    const good = snapshot({ turns: [turn], recordedAt: "2026-10-07T10:05:00.000Z" });
    await ingestJob(env, user, [good]);
    const later = {
      ...good,
      usageStatus: "parse_failed" as const,
      usage: [],
      toolCalls: 9,
      turns: [{ index: 0, startedAt: turn.startedAt, endedAt: turn.endedAt }, { index: 1, startedAt: "2026-10-07T10:06:00.000Z", endedAt: null }],
      recordedAt: "2026-10-07T10:10:00.000Z",
    };
    await ingestJob(env, user, [later]);
    // ほかの項目は新しいものになり、使用量は前に読めたものが残る
    expect(await getSession(env, good.sessionId)).toMatchObject({ tokens_out: 1_000_000, cost_microusd_equiv: 20_000_000, usage_status: "ok", recorded_at: later.recordedAt });
    expect(await all(env.DB, "SELECT tokens_out FROM session_usage WHERE session_id = ?", good.sessionId)).toEqual([{ tokens_out: 1_000_000 }]);
    expect(await all(env.DB, "SELECT turn_index, tokens_in, tokens_out, requests FROM session_turns WHERE session_id = ? ORDER BY turn_index", good.sessionId)).toEqual([
      { turn_index: 0, tokens_in: 10, tokens_out: 20, requests: 2 },
      { turn_index: 1, tokens_in: null, tokens_out: null, requests: null },
    ]);
    expect((await first<{ tool_calls: number }>(env.DB, "SELECT tool_calls FROM sessions WHERE id = ?", good.sessionId))?.tool_calls).toBe(9);
  });

  it("stores NULL cost when a model has no known price, but keeps the tokens", async () => {
    const { env } = testEnv();
    const user = await seedUser(env);
    const base = snapshot();
    const s = snapshot({ usage: [{ ...base.usage[0]!, modelId: "claude-future-9" }] });
    await ingestJob(env, user, [s]);
    expect(await getSession(env, s.sessionId)).toMatchObject({ tokens_out: 1_000_000, cost_microusd_equiv: null });
    const usage = await first<{ cost_microusd: number | null }>(env.DB, "SELECT cost_microusd FROM session_usage WHERE session_id = ?", s.sessionId);
    expect(usage?.cost_microusd).toBeNull();
  });

  it("fills in the cost later, once the price table knows every model of the session", async () => {
    const { env } = testEnv();
    const user = await seedUser(env);
    const base = snapshot();
    const u = base.usage[0]!;
    const s = snapshot({ usage: [{ ...u, modelId: "claude-future-9" }, { ...u, modelId: "claude-future-10" }] });
    await ingestJob(env, user, [s]);
    const { recostMissingPrices } = await import("../src/domain/recost.ts");
    // 単価が足されたことにする（1つ目のモデルだけ）
    await run(env.DB, "UPDATE session_usage SET model_id = 'claude-opus-5-5' WHERE session_id = ? AND model_id = 'claude-future-9'", s.sessionId);
    expect(await recostMissingPrices(env.DB)).toBe(0);
    // 1つでも単価がなければ、セッションの金額は空のまま（少なく見せない）。わかったモデルの分は入る
    expect((await getSession(env, s.sessionId))?.cost_microusd_equiv).toBeNull();
    expect(await all(env.DB, "SELECT model_id, cost_microusd FROM session_usage WHERE session_id = ? ORDER BY model_id", s.sessionId)).toEqual([
      { model_id: "claude-future-10", cost_microusd: null },
      { model_id: "claude-opus-5-5", cost_microusd: 20_000_000 },
    ]);
    await run(env.DB, "UPDATE session_usage SET model_id = 'claude-opus-5-5', speed = 'fast' WHERE session_id = ? AND model_id = 'claude-future-10'", s.sessionId);
    expect(await recostMissingPrices(env.DB)).toBe(1);
    expect((await getSession(env, s.sessionId))?.cost_microusd_equiv).toBeGreaterThan(20_000_000);
  });

  it("ignores older snapshots and keeps the newest", async () => {
    const { env } = testEnv();
    const user = await seedUser(env);
    const newer = snapshot({ recordedAt: "2026-10-07T10:10:00.000Z", toolCalls: 9 });
    const older = { ...newer, recordedAt: "2026-10-07T10:01:00.000Z", toolCalls: 1 };
    await ingestJob(env, user, [newer]);
    await ingestJob(env, user, [older]); // キューの処理で古いものが届いても上書きしない
    const row = await first<{ tool_calls: number }>(env.DB, "SELECT tool_calls FROM sessions WHERE id = ?", newer.sessionId);
    expect(row?.tool_calls).toBe(9);
  });

  it("does not let another user overwrite a session", async () => {
    const { env } = testEnv();
    const alice = await seedUser(env);
    const mallory = await seedUser(env);
    const s = snapshot();
    await ingestJob(env, alice, [s]);
    await ingestJob(env, mallory, [{ ...s, recordedAt: "2026-10-08T00:00:00.000Z", toolCalls: 999 }]);
    const row = await first<{ user_id: string; tool_calls: number }>(env.DB, "SELECT user_id, tool_calls FROM sessions WHERE id = ?", s.sessionId);
    expect(row).toEqual({ user_id: alice.id, tool_calls: 3 });
  });

  it("keeps sessions from unknown repositories and asks for an access re-check", async () => {
    const { env, jobs } = testEnv();
    const user = await seedUser(env);
    const s = snapshot({ repoHmac: "f".repeat(64) });
    await ingestJob(env, user, [s]);
    expect((await getSession(env, s.sessionId))?.project_id).toBeNull();
    expect(jobs).toEqual([{ type: "sync_access", userId: user.id }]);
    // 直後にもう一度届いても、確認は繰り返さない
    await ingestJob(env, user, [snapshot({ repoHmac: "e".repeat(64) })]);
    expect(jobs).toHaveLength(1);
  });
});

describe("repository lines from the CLI", () => {
  it("stores per-language lines once per commit and language, without file names", async () => {
    const { env } = testEnv();
    const user = await seedUser(env);
    const project = await seedProject(env);
    const hmac = await grantAccess(env, user, project);
    const repoLines = {
      headSha: "d".repeat(40),
      takenAt: "2026-10-08T00:00:00.000Z",
      rulesVersion: "2026-10-08.1",
      truncated: false,
      languages: [
        { language: "typescript", files: 120, lines: 15000 },
        { language: "markdown", files: 10, lines: 900 },
      ],
    };
    await ingestJob(env, user, [snapshot({ repoHmac: hmac, repoLines })]);
    await ingestJob(env, user, [snapshot({ repoHmac: hmac, repoLines })]);
    const rows = await all<{ project_id: string; language: string; lines: number }>(env.DB, "SELECT project_id, language, lines FROM repo_snapshots ORDER BY language");
    expect(rows).toEqual([
      { project_id: project.id, language: "markdown", lines: 900 },
      { project_id: project.id, language: "typescript", lines: 15000 },
    ]);

    // 新しい規則で同じコミットを数え直すと上書きし、テストの行数も残す（ADR 0029）。古い規則では上書きしない
    const recount = { ...repoLines, takenAt: "2026-10-14T00:00:00.000Z", rulesVersion: "2026-10-14.1", languages: [{ language: "typescript", files: 300, lines: 40000, testFiles: 90, testLines: 12000 }] };
    await ingestJob(env, user, [snapshot({ repoHmac: hmac, repoLines: recount })]);
    await ingestJob(env, user, [snapshot({ repoHmac: hmac, repoLines: { ...repoLines, takenAt: "2026-10-15T00:00:00.000Z" } })]);
    expect(await all(env.DB, "SELECT language, taken_at, lines, test_lines, rules_version FROM repo_snapshots ORDER BY language")).toEqual([
      { language: "markdown", taken_at: "2026-10-08T00:00:00.000Z", lines: 900, test_lines: null, rules_version: "2026-10-08.1" },
      { language: "typescript", taken_at: "2026-10-14T00:00:00.000Z", lines: 40000, test_lines: 12000, rules_version: "2026-10-14.1" },
    ]);
  });
});

describe("rework per commit from the CLI", () => {
  it("stores per-commit lines and origins, and replaces them with the newer snapshot", async () => {
    const { env } = testEnv();
    const user = await seedUser(env);
    const a = "a".repeat(40);
    const b = "b".repeat(40);
    const stat = (sha: string, origins: { sha: string; lines: number }[]) => ({
      sha,
      authoredAt: "2026-10-08T00:00:00.000Z",
      linesAdded: 10,
      linesDeleted: 4,
      recentReplaced: origins.reduce((x, o) => x + o.lines, 0),
      olderReplaced: 1,
      origins,
      truncated: false,
      rulesVersion: "2026-10-08.1",
    });
    await ingestJob(env, user, [snapshot({ sessionId: "s1", commits: [a], commitStats: [stat(a, [])], recordedAt: "2026-10-08T00:00:00.000Z" })]);
    await ingestJob(env, user, [
      snapshot({ sessionId: "s1", commits: [b, a], commitStats: [stat(a, []), stat(b, [{ sha: a, lines: 3 }])], recordedAt: "2026-10-08T01:00:00.000Z" }),
    ]);
    expect(await all(env.DB, "SELECT sha, lines_added, recent_replaced, older_replaced, truncated FROM commit_stats ORDER BY sha")).toEqual([
      { sha: a, lines_added: 10, recent_replaced: 0, older_replaced: 1, truncated: 0 },
      { sha: b, lines_added: 10, recent_replaced: 3, older_replaced: 1, truncated: 0 },
    ]);
    expect(await all(env.DB, "SELECT sha, origin_sha, lines FROM commit_rework")).toEqual([{ sha: b, origin_sha: a, lines: 3 }]);
  });

  it("stores lines per language for each commit", async () => {
    const { env } = testEnv();
    const user = await seedUser(env);
    const c = "c".repeat(40);
    const stat = {
      sha: c,
      authoredAt: "2026-10-08T00:00:00.000Z",
      linesAdded: 12,
      linesDeleted: 3,
      recentReplaced: 0,
      olderReplaced: 0,
      origins: [],
      truncated: false,
      rulesVersion: "2026-10-08.2",
      langLines: [
        { language: "typescript", additions: 10, deletions: 3 },
        { language: "css", additions: 2, deletions: 0 },
      ],
    };
    await ingestJob(env, user, [snapshot({ sessionId: "s-lang", commits: [c], commitStats: [stat], recordedAt: "2026-10-08T00:00:00.000Z" })]);
    await ingestJob(env, user, [snapshot({ sessionId: "s-lang", commits: [c], commitStats: [stat], recordedAt: "2026-10-08T01:00:00.000Z" })]);
    expect(await all(env.DB, "SELECT language, additions, deletions FROM commit_lang_lines WHERE session_id = 's-lang' ORDER BY language")).toEqual([
      { language: "css", additions: 2, deletions: 0 },
      { language: "typescript", additions: 10, deletions: 3 },
    ]);
  });
});

describe("AI running time inputs (schemaVersion 5)", () => {
  it("stores each turn's permission wait and last hook time, and leaves them NULL for older CLIs", async () => {
    const { env } = testEnv();
    const user = await seedUser(env);
    await ingestJob(env, user, [
      snapshot({
        sessionId: "ai-time",
        turns: [
          { index: 0, startedAt: "2026-10-07T10:00:00.000Z", endedAt: "2026-10-07T10:04:00.000Z", permissionWaitSeconds: 60, lastEventAt: "2026-10-07T10:04:00.000Z" },
          { index: 1, startedAt: "2026-10-07T10:05:00.000Z", endedAt: null },
        ],
      }),
    ]);
    const rows = await all(env.DB, "SELECT turn_index, permission_wait_seconds, last_event_at FROM session_turns WHERE session_id = 'ai-time' ORDER BY turn_index");
    expect(rows).toEqual([
      { turn_index: 0, permission_wait_seconds: 60, last_event_at: "2026-10-07T10:04:00.000Z" },
      { turn_index: 1, permission_wait_seconds: null, last_event_at: null },
    ]);
  });
});

describe("research inputs from the CLI (schemaVersion 5)", () => {
  it("stores per-turn reasoning tokens, subagent breakdown, compactions, files per commit, the prompt setting and frameworks", async () => {
    const { env } = testEnv();
    const user = await seedUser(env);
    const project = await seedProject(env);
    const hmac = await grantAccess(env, user, project);
    const usage = { inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4, requests: 1, maxContextTokens: 8, subagentRequests: 1, subagentTokens: 9, thinkingTokens: 5, subagentInputTokens: 6, subagentCacheReadTokens: 7, subagentOutputTokens: 8 };
    await ingestJob(env, user, [
      snapshot({
        sessionId: "ri-1",
        repoHmac: hmac,
        promptTextEnabled: false,
        turns: [{ index: 0, startedAt: "2026-10-07T10:00:00.000Z", endedAt: "2026-10-07T10:04:00.000Z", usage, compactions: 2, autoCompactions: 1 }],
        commitStats: [{ sha: "a".repeat(40), authoredAt: "2026-10-07T10:03:00.000Z", linesAdded: 1, linesDeleted: 0, recentReplaced: 0, olderReplaced: 0, origins: [], truncated: false, rulesVersion: "r", filesChanged: 3 }],
        repoLines: { headSha: "b".repeat(40), takenAt: "2026-10-07T10:00:00.000Z", rulesVersion: "r", truncated: false, languages: [{ language: "typescript", files: 1, lines: 1 }], frameworks: ["Hono", "React Native"], frameworkRulesVersion: "f1" },
      }),
    ]);
    expect(await first(env.DB, "SELECT thinking_tokens, subagent_input_tokens, subagent_cache_read_tokens, subagent_output_tokens, compactions, auto_compactions FROM session_turns WHERE session_id = 'ri-1'")).toEqual({
      thinking_tokens: 5,
      subagent_input_tokens: 6,
      subagent_cache_read_tokens: 7,
      subagent_output_tokens: 8,
      compactions: 2,
      auto_compactions: 1,
    });
    expect(await first(env.DB, "SELECT prompt_text_enabled FROM sessions WHERE id = 'ri-1'")).toEqual({ prompt_text_enabled: 0 });
    expect(await first(env.DB, "SELECT files_changed FROM commit_stats WHERE session_id = 'ri-1'")).toEqual({ files_changed: 3 });
    expect(await all(env.DB, "SELECT framework FROM repo_frameworks WHERE project_id = ? ORDER BY framework", project.id)).toEqual([{ framework: "Hono" }, { framework: "React Native" }]);
  });
});

describe("a session whose earlier records stopped arriving (ADR 0028)", () => {
  it("keeps the earlier start and prompts when a later snapshot only covers the second half", async () => {
    const { env } = testEnv();
    const user = await seedUser(env);
    const id = "renamed-session";
    const turn = (index: number, startedAt: string) => ({ index, startedAt, endedAt: startedAt });
    await ingestJob(env, user, [
      snapshot({
        sessionId: id,
        startedAt: "2026-10-08T08:00:00.000Z",
        turns: [turn(0, "2026-10-08T08:01:00.000Z"), turn(1, "2026-10-09T08:01:00.000Z")],
        featureMarks: [{ turnIndex: 1, feature: 3, kind: "declare", at: "2026-10-09T08:02:00.000Z" }],
        recordedAt: "2026-10-09T09:00:00.000Z",
      }),
    ]);
    // 改名で PC の記録の置き場所が変わり、10月13日からの記録だけが届いた
    await ingestJob(env, user, [
      snapshot({
        sessionId: id,
        startedAt: "2026-10-13T11:11:00.000Z",
        turns: [turn(0, "2026-10-13T11:11:00.000Z"), turn(1, "2026-10-13T12:00:00.000Z")],
        featureMarks: [{ turnIndex: 1, feature: 4, kind: "declare", at: "2026-10-13T12:01:00.000Z" }],
        recordedAt: "2026-10-13T12:30:00.000Z",
      }),
    ]);
    expect((await first<{ started_at: string }>(env.DB, "SELECT started_at FROM sessions WHERE id = ?", id))?.started_at).toBe("2026-10-08T08:00:00.000Z");
    expect(await all(env.DB, "SELECT turn_index, started_at FROM session_turns WHERE session_id = ? ORDER BY turn_index", id)).toEqual([
      { turn_index: 0, started_at: "2026-10-08T08:01:00.000Z" },
      { turn_index: 1, started_at: "2026-10-09T08:01:00.000Z" },
      { turn_index: 2, started_at: "2026-10-13T11:11:00.000Z" },
      { turn_index: 3, started_at: "2026-10-13T12:00:00.000Z" },
    ]);
    expect(await all(env.DB, "SELECT idx, turn_index, feature_ordinal FROM session_feature_marks WHERE session_id = ? ORDER BY idx", id)).toEqual([
      { idx: 0, turn_index: 1, feature_ordinal: 3 },
      { idx: 1, turn_index: 3, feature_ordinal: 4 },
    ]);

    // ふつうの送信（最初からのプロンプトがすべて入っている）では、今までどおり置きかえる
    await ingestJob(env, user, [
      snapshot({
        sessionId: id,
        startedAt: "2026-10-08T08:00:00.000Z",
        turns: [turn(0, "2026-10-08T08:01:00.000Z"), turn(1, "2026-10-09T08:01:00.000Z"), turn(2, "2026-10-13T11:11:00.000Z")],
        recordedAt: "2026-10-13T13:00:00.000Z",
      }),
    ]);
    expect((await all(env.DB, "SELECT turn_index FROM session_turns WHERE session_id = ? ORDER BY turn_index", id)).length).toBe(3);
  });
});
