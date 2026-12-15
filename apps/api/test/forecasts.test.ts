import { describe, expect, it } from "vitest";
import { all, first, run } from "../src/db.ts";
import { FORECAST_METHOD_VERSION, scheduleForecasts } from "../src/domain/forecasts.ts";
import type { TaskRow } from "../src/domain/dashboard-types.ts";
import { handleJob } from "../src/queue/consumer.ts";
import { grantAccess, ingestJob, seedProject, seedUser, snapshot, testEnv } from "./helpers.ts";

describe("daily forecasts", () => {
  it("queues one job per active project and stores one row per project and day", async () => {
    const { env, jobs } = testEnv();
    const project = await seedProject(env);
    const removed = await seedProject(env);
    await run(env.DB, "UPDATE projects SET removed_at = ? WHERE id = ?", "2026-10-01T00:00:00Z", removed.id);
    const user = await seedUser(env);
    const hmac = await grantAccess(env, user, project);
    await ingestJob(env, user, [snapshot({ repoHmac: hmac })]);
    jobs.length = 0;

    expect(await scheduleForecasts(env, "2026-10-07T01:00:00.000Z")).toBe(1);
    // プロジェクトごとの記録と、そのあとの γ の計算（1日1回）
    expect(jobs).toEqual([{ type: "forecast", projectId: project.id, asOf: "2026-10-07" }, { type: "gamma" }]);

    // 同じ日に2回実行しても1行
    await handleJob(jobs[0]!, env);
    await handleJob(jobs[0]!, env);
    const rows = await all(env.DB, "SELECT * FROM forecasts WHERE project_id = ?", project.id);
    expect(rows).toEqual([
      expect.objectContaining({
        as_of: "2026-10-07",
        method_version: FORECAST_METHOD_VERSION,
        spent_micro: 20_000_000,
        remaining_micro: null, // 機能の一覧（要件定義書）がまだないので出せない
        open_tasks: 0,
        done_tasks: 0,
      }),
    ]);
  });
});

describe("days left by work pace (ADR 0023)", () => {
  it("stores what the finish date was computed from, with the entered deadline", async () => {
    const { env, jobs } = testEnv();
    const project = await seedProject(env);
    const user = await seedUser(env);
    const hmac = await grantAccess(env, user, project);
    await ingestJob(env, user, [snapshot({ repoHmac: hmac })]);
    await run(env.DB, "INSERT INTO wbs_versions (id, project_id, created_at, docs_count, docs_bytes, open_issues_count, model_id, prompt_version, status) VALUES ('vp', ?, '2026-10-01', 1, 1, 0, 'm', 'p', 'ok')", project.id);
    await run(
      env.DB,
      `INSERT INTO wbs_features (id, wbs_version_id, project_id, ordinal, name_enc, bottomup_tokens_in, bottomup_tokens_out, bottomup_minutes, fp_ei, fp_complexity)
       VALUES ('pa', 'vp', ?, 1, 'x', 0, 1000, 120, 2, 'low'), ('pb', 'vp', ?, 2, 'x', 0, 1000, 240, 3, 'low')`,
      project.id,
      project.id,
    );
    await run(env.DB, "INSERT INTO project_deadlines (project_id, due_on, entered_by, entered_at) VALUES (?, '2026-10-01', ?, '2026-10-01T00:00:00Z')", project.id, user.id);
    await run(env.DB, "INSERT INTO project_deadlines (project_id, due_on, entered_by, entered_at) VALUES (?, '2026-12-31', ?, '2026-10-02T00:00:00Z')", project.id, user.id);
    jobs.length = 0;
    await scheduleForecasts(env, new Date().toISOString());
    await handleJob(jobs.find((j) => j.type === "forecast" && j.projectId === project.id)!, env);
    const row = await first<Record<string, unknown>>(env.DB, "SELECT * FROM forecasts WHERE project_id = ?", project.id);
    expect(row).toMatchObject({
      // プロンプト回数からの見積もり（ADR 0025）：どちらも複雑度 A（FP 6・9）→ 3回 × 30分（仮の値）＝ 1.5時間ずつ
      days_basis: "size",
      remaining_work_hours: 3,
      remaining_work_days: 1.5, // 記録が少ないので1日2時間の前提
      pace_learned: 0,
      hours_per_workday: 2,
      open_fp: 15, // 低い EI：2 × 3、3 × 3
      done_fp: 0,
      worked_days: 1,
      deadline_on: "2026-12-31", // 最新の入力
      deadline_source: "user",
    });
    expect(row?.["projected_finish"]).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(row?.["days_left"]).toBe(2);
    expect(JSON.parse(String(row?.["weekday_profile"]))).toHaveLength(7);

    // 予定（PV）のベースラインを納期で作り、その日の PV・EV・AC を残す（ADR 0024）
    const baselines = await all<Record<string, unknown>>(env.DB, "SELECT * FROM evm_baselines WHERE project_id = ?", project.id);
    expect(baselines).toEqual([
      expect.objectContaining({ reason: "initial", wbs_version_id: "vp", finish_on: "2026-12-31", finish_source: "deadline", deadline_on: "2026-12-31", bac_human_seconds: 3 * 3600 }),
    ]);
    expect(row).toMatchObject({ evm_baseline_id: baselines[0]?.["id"], ev_ai_micro: 0, ev_human_seconds: 0, bac_human_seconds: 3 * 3600 });
    // PV は作業を始めた日の 0 から、納期に BAC になる直線（ADR 0024）
    const startOn = String(row?.["start_date"]);
    expect(baselines[0]).toMatchObject({ start_on: startOn, ev_ai_start_micro: 0, ev_human_start_seconds: 0 });
    const start = Date.parse(`${startOn}T00:00:00+09:00`);
    const expected = Number(row?.["bac_ai_micro"]) * ((Date.now() - start) / (Date.parse("2027-01-01T00:00:00+09:00") - start));
    expect(Math.abs(Number(row?.["pv_ai_micro"]) - expected)).toBeLessThanOrEqual(Number(row?.["bac_ai_micro"]) * 0.001 + 1);
    // 機能ごとの予算額を固定する（EV はこれで数える）
    const budgets = await all<{ feature_id: string; budget_human_seconds: number | null }>(
      env.DB,
      "SELECT feature_id, budget_human_seconds FROM evm_baseline_features WHERE baseline_id = ? ORDER BY feature_id",
      baselines[0]?.["id"],
    );
    expect(budgets.map((b) => b.feature_id)).toEqual(["pa", "pb"]);
    expect(budgets.reduce((a, b) => a + (b.budget_human_seconds ?? 0), 0)).toBe(3 * 3600);
    // 見積もりの出どころを残し、変わったら引き直せるようにする
    expect(baselines[0]?.["estimate_basis"]).toMatch(/^X:A=prior,B=prior,C=prior;cost=\w+;supervise=\w+$/);

    // 同じ日にもう一度：計画は変わらないので作り直さない。納期が変わったら作り直す
    await handleJob(jobs.find((j) => j.type === "forecast" && j.projectId === project.id)!, env);
    await run(env.DB, "INSERT INTO project_deadlines (project_id, due_on, entered_by, entered_at) VALUES (?, '2027-01-31', ?, '2026-10-03T00:00:00Z')", project.id, user.id);
    await handleJob(jobs.find((j) => j.type === "forecast" && j.projectId === project.id)!, env);
    const reasons = await all<{ reason: string }>(env.DB, "SELECT reason FROM evm_baselines WHERE project_id = ? ORDER BY id", project.id);
    expect(reasons.map((r) => r.reason)).toEqual(["initial", "deadline"]);
  });
});

describe("research completion of features", () => {
  it("records completion, finalizes after 7 quiet days, and keeps finalized ones", async () => {
    const { recordFeatureCompletion } = await import("../src/domain/forecasts.ts");
    const { env } = testEnv();
    const p = await seedProject(env);
    await run(env.DB, "INSERT INTO wbs_versions (id, project_id, created_at, docs_count, docs_bytes, open_issues_count, model_id, prompt_version, status) VALUES ('v', ?, '2026-01-01', 1, 1, 0, 'm', 'p', 'ok')", p.id);
    await run(env.DB, "INSERT INTO wbs_features (id, wbs_version_id, project_id, ordinal, name_enc) VALUES ('fa', 'v', ?, 1, 'x'), ('fb', 'v', ?, 2, 'x')", p.id, p.id);
    const row = (id: string, state: "done" | "doing", closedAt: string | null): TaskRow => ({
      kind: "feature", id, number: 1, title: "", description: null, lastActivityAt: null, url: null, state, stateSource: "auto", costMicro: 0, unknownCostSessions: 0, activeSeconds: 0, sessions: 0, failedSessions: 0, models: [], closedAt, candidate: false, stateSince: closedAt,
    });
    await recordFeatureCompletion(env.DB, [row("fa", "done", "2026-09-01T00:00:00.000Z"), row("fb", "done", "2026-10-02T00:00:00.000Z")], "2026-10-08T00:00:00.000Z");
    const get = (id: string) => first<{ completed_at: string | null; finalized_at: string | null; auto_done_at: string | null }>(env.DB, "SELECT completed_at, finalized_at, auto_done_at FROM wbs_features WHERE id = ?", id);
    expect(await get("fa")).toEqual({ completed_at: "2026-09-01T00:00:00.000Z", finalized_at: "2026-09-08T00:00:00.000Z", auto_done_at: "2026-09-01T00:00:00.000Z" });
    expect((await get("fb"))?.finalized_at).toBeNull();
    // 作業が戻ってきた：確定していない fb は完了を取り消し、確定した fa はそのまま
    await recordFeatureCompletion(env.DB, [row("fa", "doing", null), row("fb", "doing", null)], "2026-10-09T00:00:00.000Z");
    expect((await get("fa"))?.completed_at).toBe("2026-09-01T00:00:00.000Z");
    expect((await get("fb"))?.completed_at).toBeNull();

    // 研究データから外した機能は、7日たっても確定しない
    await run(env.DB, "INSERT INTO wbs_features (id, wbs_version_id, project_id, ordinal, name_enc, research_excluded_at, research_excluded_reason) VALUES ('fx', 'v', ?, 3, 'x', '2026-10-01T00:00:00Z', 'mixed')", p.id);
    await recordFeatureCompletion(env.DB, [row("fx", "done", "2026-09-01T00:00:00.000Z")], "2026-10-09T00:00:00.000Z");
    expect(await get("fx")).toMatchObject({ completed_at: "2026-09-01T00:00:00.000Z", finalized_at: null });
  });
});
