/**
 * キューの処理。失敗したメッセージだけを再試行に回す（max_retries は wrangler.jsonc）。
 * 試しきっても失敗したものは捨てずに R2 の failed-jobs/ に残す
 */
import { measureProjectSize } from "../estimate/project-size.ts";
import { postPrComment } from "../domain/notify.ts";
import { refreshPredictionModel } from "../estimate/predict.ts";
import { sessionSnapshotSchema } from "@deploycast/shared";
import { first, run } from "../db.ts";
import { attachUnmatchedSessions, shouldResync, syncUserAccess } from "../domain/access.ts";
import { recordForecast } from "../domain/forecasts.ts";
import { importPrDetails } from "../domain/pr-details.ts";
import { applyGitHubEvent, backfillProject } from "../domain/github-events.ts";
import { linkSession } from "../domain/linker.ts";
import { saveSnapshot } from "../domain/sessions.ts";
import { linkBranch, linkCommits, linkTask } from "../estimate/link.ts";
import { refreshGammaAndEstimates } from "../estimate/gamma.ts";
import { buildWbs, maybeStartWbs, updateWbs } from "../estimate/wbs.ts";
import { measureFp } from "../estimate/fp-measure.ts";
import { nowIso } from "../lib/time.ts";
import type { Job } from "./messages.ts";

/** wrangler.jsonc の max_retries と同じ。最初の1回と合わせて、これだけ試したら最後 */
export const MAX_RETRIES = 5;

/** 試しきっても失敗した仕事の置き場所（R2）。捨てずに残し、あとでやり直せるようにする */
export const FAILED_JOBS_PREFIX = "failed-jobs/";

/**
 * 失敗した仕事は、間を空けて（30秒・1分・2分・4分・8分）やり直す。
 * 試しきっても失敗した仕事は、捨てずに R2 に残す（キューの仕事には文章を入れていないので、残しても ADR 0001 に反しない）
 */
export async function handleBatch(batch: MessageBatch<Job>, env: Env): Promise<void> {
  for (const message of batch.messages) {
    try {
      await handleJob(message.body, env);
      message.ack();
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      console.error(`job ${message.body.type} failed`, reason);
      if (message.attempts > MAX_RETRIES) {
        try {
          await keepFailedJob(env, message.id, message.body, reason, message.attempts);
          message.ack();
        } catch {
          message.retry();
        }
      } else {
        message.retry({ delaySeconds: 30 * 2 ** (message.attempts - 1) });
      }
    }
  }
}

async function keepFailedJob(env: Env, id: string, job: Job, reason: string, attempts: number): Promise<void> {
  const at = nowIso();
  await env.RAW.put(`${FAILED_JOBS_PREFIX}${at.slice(0, 10)}/${job.type}/${id}.json`, JSON.stringify({ job, reason: reason.slice(0, 500), attempts, failedAt: at }), {
    httpMetadata: { contentType: "application/json" },
    customMetadata: { type: job.type, failedAt: at },
  });
}

export async function handleJob(job: Job, env: Env): Promise<void> {
  const now = nowIso();
  switch (job.type) {
    case "ingest":
      return processIngest(env, job, now);
    case "github":
      return applyGitHubEvent(env, job.event, now);
    case "backfill":
      return backfillProject(env, job.projectId, now);
    case "sync_access":
      return syncUserAccess(env, job.userId, now);
    case "forecast":
      return recordForecast(env, job.projectId, job.asOf, now);
    case "wbs_build":
      return buildWbs(env, job.projectId, job.versionId, now);
    case "wbs_update":
      return updateWbs(env, job.projectId, job.pushedAt, now);
    case "link_commits":
      return linkCommits(env, job.projectId, job.shas, now);
    case "link_branch":
      return linkBranch(env, job.projectId, job.branch, now);
    case "link_task":
      return linkTask(env, job.projectId, job.kind, job.number, now);
    case "pr_details":
      return importPrDetails(env, job.projectId, job.number);
    case "gamma":
      await refreshGammaAndEstimates(env.DB, now);
      await refreshPredictionModel(env.DB, now);
      return;
    case "pr_comment":
      await postPrComment(env, job.projectId, job.number, now);
      return;
    case "measure_size":
      return measureProjectSize(env, job.projectId, now);
    case "fp_measure":
      return measureFp(env, job.measurementId, now);
  }
}

/**
 * セッションがプロジェクトに入ったあと：最初のセッションなら WBS を作り始め（ADR 0011 §1）、
 * WBS があれば、まだ対応づけていないブランチを機能に対応づける（ADR 0012 §2）
 */
async function afterSession(env: Env, projectId: string, branch: string | null, now: string): Promise<void> {
  if (await maybeStartWbs(env, projectId, now)) return;
  if (branch === null) return;
  const linked = await first<{ branch: string }>(env.DB, "SELECT branch FROM branch_feature_links WHERE project_id = ? AND branch = ?", projectId, branch);
  const hasFeatures = await first<{ id: string }>(env.DB, "SELECT id FROM wbs_features WHERE project_id = ? AND removed_at IS NULL LIMIT 1", projectId);
  if (linked === null && hasFeatures !== null) {
    const job: Job = { type: "link_branch", projectId, branch };
    await env.JOBS.send(job);
  }
}

async function processIngest(env: Env, job: Extract<Job, { type: "ingest" }>, now: string): Promise<void> {
  let unmatched = false;
  for (const key of job.r2Keys) {
    const object = await env.RAW.get(key);
    if (object === null) continue; // 生データがなければ処理しようがない（再試行しても同じ）
    const snapshot = sessionSnapshotSchema.parse(await object.json());
    const result = await saveSnapshot(env.DB, snapshot, { userId: job.userId, apiKeyId: job.apiKeyId }, job.receivedAt);
    if (result !== "saved") continue;
    await linkSession(env.DB, snapshot.sessionId, now);
    if (snapshot.repoHmac !== null) {
      const row = await first<{ project_id: string | null; branch: string | null }>(env.DB, "SELECT project_id, branch FROM sessions WHERE id = ?", snapshot.sessionId);
      if (row?.project_id === null) unmatched = true;
      else if (row !== null) await afterSession(env, row.project_id, row.branch, now);
    }
  }
  await attachUnmatchedSessions(env.DB, job.userId, now);

  // 知らないリポジトリから届いた：App を入れた直後か、新しく AI の開発を始めたリポジトリかもしれないので、
  // アクセスを確認し直す（「すべてのリポジトリ」を許可していれば、ここで記録に足す。ADR 0031。間隔を空ける）
  if (unmatched && (await shouldResync(env.DB, job.userId, now))) {
    await run(env.DB, "UPDATE users SET access_synced_at = ? WHERE id = ?", now, job.userId);
    const sync: Job = { type: "sync_access", userId: job.userId };
    await env.JOBS.send(sync);
  }
}
