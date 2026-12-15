import { describe, expect, it } from "vitest";
import { all, run } from "../src/db.ts";
import type { AggregateInput } from "../src/domain/aggregate.ts";
import type { TaskRow } from "../src/domain/dashboard-types.ts";
import { recordStateEvents, recordTurnFeatures, turnIntent } from "../src/estimate/history.ts";
import { grantAccess, ingestJob, seedProject, seedUser, snapshot, testEnv } from "./helpers.ts";

async function setup() {
  const { env } = testEnv();
  const user = await seedUser(env);
  const project = await seedProject(env);
  const hmac = await grantAccess(env, user, project);
  const v = `hv-${project.id}`;
  await run(env.DB, "INSERT INTO wbs_versions (id, project_id, created_at, docs_count, docs_bytes, open_issues_count, model_id, prompt_version, status) VALUES (?, ?, '2026-10-01', 1, 1, 0, 'm', 'p', 'ok')", v, project.id);
  const [h1, h2] = [`${v}-1`, `${v}-2`];
  await run(env.DB, "INSERT INTO wbs_features (id, wbs_version_id, project_id, ordinal, name_enc) VALUES (?, ?, ?, 1, 'x'), (?, ?, ?, 2, 'x')", h1, v, project.id, h2, v, project.id);
  return { env, user, project, hmac, h1, h2 };
}

const task = (id: string, state: TaskRow["state"], source: TaskRow["stateSource"], since: string | null, candidate = false): TaskRow => ({
  kind: "feature", id, number: 1, title: "", description: null, lastActivityAt: null, url: null, state, stateSource: source, costMicro: 0, unknownCostSessions: 0, activeSeconds: 0,
  sessions: 0, failedSessions: 0, models: [], closedAt: state === "done" ? since : null, candidate, stateSince: since,
});

describe("feature state history", () => {
  it("adds a row only when the state or its basis changes, keeping start, completion, basis and reopenings", async () => {
    const { env, project, h1 } = await setup();
    const day = (d: number) => `2026-10-${String(d).padStart(2, "0")}T00:00:00.000Z`;
    await recordStateEvents(env.DB, project.id, [task(h1, "todo", "activity", null)], day(1));
    await recordStateEvents(env.DB, project.id, [task(h1, "doing", "activity", day(2))], day(3));
    await recordStateEvents(env.DB, project.id, [task(h1, "doing", "activity", day(2))], day(4)); // 変わらない
    await recordStateEvents(env.DB, project.id, [task(h1, "doing", "agent", day(5), true)], day(5)); // 完了候補
    await recordStateEvents(env.DB, project.id, [task(h1, "done", "user", day(6))], day(6)); // ユーザーが確認
    await recordStateEvents(env.DB, project.id, [task(h1, "doing", "activity", day(8))], day(9)); // 作業中に戻った
    const rows = await all(env.DB, "SELECT state, source, at, recorded_at FROM feature_state_events WHERE feature_id = ? ORDER BY id", h1);
    expect(rows).toEqual([
      { state: "todo", source: "activity", at: day(1), recorded_at: day(1) },
      { state: "doing", source: "activity", at: day(2), recorded_at: day(3) },
      { state: "candidate", source: "agent", at: day(5), recorded_at: day(5) },
      { state: "done", source: "user", at: day(6), recorded_at: day(6) },
      { state: "doing", source: "activity", at: day(8), recorded_at: day(9) },
    ]);
  });
});

describe("turn features", () => {
  const tfs = `tf-${Math.random().toString(36).slice(2)}`;
  it("stores each prompt's feature, how it was assigned, whether it came after completion, and its type", async () => {
    const { env, user, project, hmac, h1, h2 } = await setup();
    await ingestJob(env, user, [snapshot({ sessionId: tfs, repoHmac: hmac })]);
    await run(env.DB, "INSERT INTO feature_state_events (feature_id, project_id, state, source, at, recorded_at) VALUES (?, ?, 'done', 'agent', '2026-10-07T10:02:00.000Z', 'x')", h1, project.id);
    const input = {
      features: [{ id: h1 }, { id: h2 }],
      sessions: [{ id: tfs, branch: null, issueNumber: null, prNumber: null }],
      sessionCommits: [],
      commitLinks: [],
      branchLinks: [],
      taskLinks: [],
      marks: [
        { sessionId: tfs, turnIndex: 0, featureId: h1, kind: "declare", at: "2026-10-07T10:00:10.000Z" },
        { sessionId: tfs, turnIndex: 2, featureId: h2, kind: "declare", at: "2026-10-07T10:04:10.000Z" },
      ],
    } as unknown as AggregateInput;
    const turn = (i: number, min: number, extra: Record<string, unknown>) => ({
      session_id: tfs, turn_index: i, started_at: `2026-10-07T10:0${min}:00.000Z`, interrupted: 0, tools_not_completed: 0, auto_denials: 0,
      tokens_in: 0, tokens_out: 1, tokens_cache_read: 0, tokens_cache_write: 0, ...extra,
    });
    await recordTurnFeatures(env.DB, project.id, input, [
      turn(0, 0, { prompt_check: "none" }),
      turn(1, 3, { prompt_check: "keyword", intent: "human_fix" }), // 完了（10:02）のあと
      turn(2, 4, { prompt_check: "not_sent" }),
    ], [], "2026-10-08T00:00:00.000Z");
    const rows = await all(env.DB, "SELECT turn_index, feature_id, method, confidence, after_done, intent, intent_method FROM turn_features WHERE session_id = ? ORDER BY turn_index", tfs);
    expect(rows).toEqual([
      { turn_index: 0, feature_id: h1, method: "mark", confidence: 1, after_done: 0, intent: "new", intent_method: "rule" },
      { turn_index: 1, feature_id: h1, method: "mark", confidence: 1, after_done: 1, intent: "human_fix", intent_method: "jev" },
      { turn_index: 2, feature_id: h2, method: "mark", confidence: 1, after_done: 0, intent: null, intent_method: "not_sent" },
    ]);
  });

  it("names how the prompt type was decided", () => {
    expect(turnIntent({ prompt_check: "same_work", intent: null })).toEqual({ intent: null, method: "pending" });
    expect(turnIntent({ prompt_check: null })).toEqual({ intent: null, method: "unknown" });
  });
});

describe("started_at_estimate", () => {
  it("marks features whose work started before their first pre-start estimate", async () => {
    const { markStartedBeforeEstimate } = await import("../src/estimate/actuals.ts");
    const { env, project, h1, h2 } = await setup();
    for (const id of [h1, h2]) {
      await run(env.DB, "INSERT INTO feature_estimates (feature_id, method, est_tokens_in, est_tokens_out, before_start, estimated_at) VALUES (?, 'bottomup', 1, 1, 1, '2026-10-05T00:00:00.000Z')", id);
    }
    // h1 は見積もりより前にコミットがある。h2 は見積もりのあと
    await run(env.DB, "INSERT INTO commit_feature_links (project_id, sha, feature_id, committed_at, model_id, linked_at) VALUES (?, 'c1', ?, '2026-10-04T00:00:00.000Z', 'm', 'x'), (?, 'c2', ?, '2026-10-06T00:00:00.000Z', 'm', 'x')", project.id, h1, project.id, h2);
    await markStartedBeforeEstimate(env.DB, project.id);
    const rows = await all<{ id: string; started_at_estimate: number }>(env.DB, "SELECT id, started_at_estimate FROM wbs_features WHERE id IN (?, ?) ORDER BY ordinal", h1, h2);
    expect(rows.map((r) => r.started_at_estimate)).toEqual([1, 0]);
  });
});

describe("featureHistory", () => {
  it("derives start, completions, basis, reopenings and user confirmation of a candidate", async () => {
    const { featureHistory } = await import("../src/estimate/research-data.ts");
    expect(featureHistory([])).toBeNull();
    expect(
      featureHistory([
        { state: "todo", source: "activity", at: "t0" },
        { state: "doing", source: "activity", at: "t1" },
        { state: "candidate", source: "agent", at: "t2" },
        { state: "done", source: "user", at: "t3" },
        { state: "doing", source: "activity", at: "t4" },
        { state: "done", source: "agent", at: "t5" },
      ]),
    ).toEqual({ startedAt: "t1", completions: 2, firstDoneAt: "t3", lastDoneAt: "t5", lastDoneSource: "agent", reopenCount: 1, wasCandidate: true, confirmedByUser: true });
  });
});
