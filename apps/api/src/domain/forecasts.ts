/**
 * 毎日の予測の記録（ADR 0007）。
 * 「あといくら」「あと何日」はその場で計算して表示するが、そのときの予測値は残らない。
 * 後から予測の当たり外れ（MMRE / PRED(25)）を測れるように、1日1回、プロジェクトごとに保存する。
 */
import { all, first, run } from "../db.ts";
import type { Job } from "../queue/messages.ts";
import { recordFeatureActuals } from "../estimate/actuals.ts";
import { recordStateEvents } from "../estimate/history.ts";
import { recordProjectSize } from "../estimate/project-size.ts";
import { linkingEnabled } from "../estimate/link.ts";
import { queueRelinkCommits } from "../estimate/wbs.ts";
import { aggregate } from "./aggregate.ts";
import { inferSessionCommits } from "./infer-commits.ts";
import { ensureBaseline, latestBaseline } from "./evm.ts";
import { estimateFeature, PROMPT_MODEL_VERSION, type PromptRates } from "../estimate/prompt-model.ts";
import { loadAggregateInput, type ProjectRow } from "./dashboard-data.ts";
import type { DashboardData } from "./dashboard-types.ts";

/** 予測方法の版。aggregate.ts の計算方法を変えたら上げる */
export const FORECAST_METHOD_VERSION = "2026-10-10.2"; // EV を 0/50/100 に。PV・EV・AC を保存（ADR 0024）

/** Cron と運営者の「今すぐ集計する」から：プロジェクトごとの記録をキューに積む（1回の実行でまとめて計算しない）。AI は使わない */
export async function scheduleForecasts(env: Env, now: string, gammaDelaySeconds = GAMMA_DELAY_SECONDS): Promise<number> {
  const projects = await all<{ id: string }>(env.DB, "SELECT id FROM projects WHERE removed_at IS NULL");
  const asOf = now.slice(0, 10);
  for (let i = 0; i < projects.length; i += 100) {
    const jobs: Job[] = projects.slice(i, i + 100).map((p) => ({ type: "forecast", projectId: p.id, asOf }));
    await env.JOBS.sendBatch(jobs.map((body) => ({ body })));
  }
  // プロジェクトごとの記録（機能ごとの実績を含む）が終わったころに、γ と見積もりを求め直す
  const gamma: Job = { type: "gamma" };
  await env.JOBS.send(gamma, { delaySeconds: gammaDelaySeconds });
  return projects.length;
}

/** プロジェクトごとの記録の後、γ を求め直すまでの待ち時間 */
const GAMMA_DELAY_SECONDS = 1800;
/** 運営者が手で集計したとき（/admin/refresh）の待ち時間。結果をすぐ見たいので短くする */
export const MANUAL_GAMMA_DELAY_SECONDS = 120;

/** 1プロジェクト分を計算して保存する。同じ日に何度実行しても1行（最後の結果）になる */
export async function recordForecast(env: Env, projectId: string, asOf: string, now: string): Promise<void> {
  const project = await first<ProjectRow>(
    env.DB,
    "SELECT id, full_name, installation_id FROM projects WHERE id = ? AND removed_at IS NULL",
    projectId,
  );
  if (project === null) return;
  // CLI が拾えなかったセッションのコミットを補う（ADR 0030 §3。過去の分もここで直る）
  await inferSessionCommits(env.DB, project.id);
  const input = await loadAggregateInput(env.DB, project, now);
  let d = aggregate(input);
  // 予定（PV）のベースライン：最初に出せた日と、要件定義書・納期が変わったときに作る（ADR 0024）
  let baseline = input.baseline ?? null;
  if (await ensureBaseline(env.DB, d, input.wbsVersionId ?? null, now)) {
    baseline = await latestBaseline(env.DB, project.id);
    d = aggregate({ ...input, baseline });
  }
  const p = d.pace;
  const e = d.evm;
  await run(
    env.DB,
    `INSERT OR REPLACE INTO forecasts (project_id, as_of, method_version, spent_micro, remaining_micro, remaining_basis,
       days_left, open_tasks, done_tasks, recorded_at,
       days_basis, remaining_work_days, remaining_work_hours, work_frequency, weekday_profile, pace_learned, hours_per_workday,
       fp_per_workday, prompts_per_fp, seconds_per_prompt, done_fp, open_fp, worked_days, start_date,
       projected_finish, deadline_on, deadline_source, days_left_spend,
       evm_baseline_id, bac_ai_micro, pv_ai_micro, ev_ai_micro, bac_human_seconds, pv_human_seconds, ev_human_seconds, ac_human_seconds, prompt_rates, pace_source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    project.id,
    asOf,
    FORECAST_METHOD_VERSION,
    d.spentMicro,
    d.remaining.kind === "ok" ? d.remaining.value.micro : null,
    d.remaining.kind === "ok" ? d.remaining.value.basis : null,
    d.daysLeft.kind === "ok" ? d.daysLeft.value.calendarDays : null,
    d.progress.open,
    d.progress.done,
    now,
    p?.basis ?? null,
    p?.remainingWorkDays ?? null,
    p?.remainingWorkHours ?? null,
    p?.workFrequency ?? null,
    p === null ? null : JSON.stringify(p.weekdays.map((w) => ({ p: round(w.p), hours: round(w.hours) }))),
    p === null ? null : p.learned ? 1 : 0,
    p?.hoursPerWorkday ?? null,
    p?.fpPerWorkday ?? null,
    null, // prompts_per_fp：ADR 0025 で複雑度ごとの X回に変えた（prompt_rates に入れる）
    p?.promptRates == null ? null : p.promptRates.supervisePerPromptSeconds + (p.promptRates.aiSecondsPerPrompt ?? 0),
    p?.doneFp ?? null,
    p?.openFp ?? null,
    p?.workedDays ?? null,
    p?.startDate ?? null,
    d.daysLeft.kind === "ok" ? d.daysLeft.value.finishOn : null,
    d.deadline?.dueOn ?? null,
    d.deadline?.source ?? null,
    p?.daysLeftSpend ?? null,
    baseline?.id ?? null,
    e?.bacMicro ?? null,
    e?.pvMicro ?? null,
    e === null || e.bacMicro === null ? null : e.evMicro,
    e?.bacHumanSeconds ?? null,
    e?.pvHumanSeconds ?? null,
    e === null || e.bacHumanSeconds === null ? null : e.evHumanSeconds,
    e?.acHumanSeconds ?? null,
    input.promptRates == null ? null : JSON.stringify(input.promptRates),
    p?.source ?? null,
  );
  // 研究用：機能ごとのプロンプト回数の見積もり（変わったときだけ1行足す。ADR 0025）
  if (input.promptRates != null) await recordPromptEstimates(env.DB, input.features, input.promptRates, d.tasks, now);
  await recordFeatureCompletion(env.DB, d.tasks, now);
  // 研究用の状態の履歴（着手・完了の日時と根拠、作業中へ戻った回数）
  await recordStateEvents(env.DB, project.id, d.tasks, now);
  // 研究用の機能ごとの実績（γ を求めるため。ADR 0011 §1.1）
  await recordFeatureActuals(env.DB, input, now);
  // 研究用：プロジェクトが終わったら、FP を残し、最終の規模を GitHub から測る（言語ごとの FP の係数。ADR 0029）
  await recordProjectSize(env, input, d.tasks, now);
  // 古い対応づけ（コミット全体で1つの機能）を、ファイルごとの判定でやり直す（ADR 0030 §2。次の記録から効く）
  if (linkingEnabled(env) && input.features.length > 0) await queueRelinkCommits(env, project.id);
}

/**
 * 機能ごとのプロンプト回数の見積もりを feature_estimates（method = 'prompt'）に残す。
 * 前の行と X回・AI コスト・監督時間が同じなら足さない。着手前の見積もりか（before_start）も残す
 */
export async function recordPromptEstimates(
  db: D1Database,
  features: { id: string; fp?: number | null }[],
  rates: PromptRates,
  tasks: DashboardData["tasks"],
  now: string,
): Promise<void> {
  if (features.length === 0) return;
  const prev = await all<{ feature_id: string; est_prompts: number | null; est_cost_micro: number | null; est_minutes: number | null }>(
    db,
    `SELECT e.feature_id, e.est_prompts, e.est_cost_micro, e.est_minutes FROM feature_estimates e
      WHERE e.method = 'prompt' AND e.feature_id IN (SELECT value FROM json_each(?))
        AND e.estimated_at = (SELECT MAX(x.estimated_at) FROM feature_estimates x WHERE x.feature_id = e.feature_id AND x.method = 'prompt')`,
    JSON.stringify(features.map((f) => f.id)),
  );
  const last = new Map(prev.map((p) => [p.feature_id, p]));
  const state = new Map(tasks.map((t) => [t.id, t.state]));
  const statements = features.flatMap((f) => {
    const e = estimateFeature(f.fp ?? null, rates);
    const minutes = Math.round(e.superviseSeconds / 60);
    const p = last.get(f.id);
    if (p !== undefined && p.est_prompts === e.prompts && p.est_cost_micro === e.aiMicro && p.est_minutes === minutes) return [];
    return [
      db
        .prepare(
          `INSERT OR REPLACE INTO feature_estimates (feature_id, method, est_cost_micro, est_minutes, est_prompts, complexity_class, model_version, before_start, estimated_at)
           VALUES (?, 'prompt', ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(f.id, e.aiMicro, minutes, e.prompts, e.cls, PROMPT_MODEL_VERSION, state.get(f.id) === "todo" ? 1 : 0, now),
    ];
  });
  if (statements.length > 0) await db.batch(statements);
}

/** 機能が確定するまでの日数（最後に完了してから、作業が戻ってこない期間。ADR 0011 §3。2026-10-21 に30日から7日へ） */
export const FINALIZE_AFTER_DAYS = 7;

/**
 * 研究用の「完了」と「確定」を残す（ADR 0011 §3、ADR 0012 §3）。
 * 完了は機能の状態から決める。完了から7日たって完了のままなら確定する。確定したものは戻さない。
 * 研究データから外した機能（research_excluded_at）は確定させない（γ・予測モデル・当たり具合に使わない）。
 */
export async function recordFeatureCompletion(db: D1Database, tasks: DashboardData["tasks"], now: string): Promise<void> {
  const statements = tasks.map((t) => {
    if (t.state === "done" && t.closedAt !== null) {
      const finalizeAt = new Date(Date.parse(t.closedAt) + FINALIZE_AFTER_DAYS * 86_400_000).toISOString();
      return db
        .prepare(
          `UPDATE wbs_features SET completed_at = CASE WHEN finalized_at IS NULL THEN ? ELSE completed_at END,
             auto_done_at = CASE WHEN ? = 'auto' THEN COALESCE(auto_done_at, ?) ELSE auto_done_at END,
             finalized_at = COALESCE(finalized_at, CASE WHEN ? <= ? AND research_excluded_at IS NULL THEN ? END)
           WHERE id = ?`,
        )
        .bind(t.closedAt, t.stateSource, t.closedAt, finalizeAt, now, finalizeAt, t.id);
    }
    // 完了でなくなった（作業が戻ってきた）：確定していなければ完了を取り消す
    return db.prepare("UPDATE wbs_features SET completed_at = NULL WHERE id = ? AND finalized_at IS NULL").bind(t.id);
  });
  if (statements.length > 0) await db.batch(statements);
}

const round = (x: number) => Math.round(x * 1000) / 1000;
