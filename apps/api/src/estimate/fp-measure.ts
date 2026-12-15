/**
 * FP を IFPUG の手順で数え直す仕事（ADR 0035）。
 * WBS を作ったとき・差分で変わったとき・運営者が積んだときに、今の機能の一覧をまるごと数え直し、
 * fp_measurements と feature_fp_counts に足していく。これまでの FP（wbs_features・wbs_feature_sizes）には触れない。
 */
import { all, first, run } from "../db.ts";
import { decrypt, encrypt, newId } from "../lib/crypto.ts";
import { withinAiBudget } from "../llm/budget.ts";
import { LlmError } from "../llm/openai.ts";
import type { Job } from "../queue/messages.ts";
import { countByFeature, IFPUG_INSTRUCTIONS, IFPUG_JSON_SCHEMA, IFPUG_METHOD_VERSION, ifpugOutputSchema, ifpugPrompt } from "./ifpug.ts";
import { askJson, estimatesEnabled, headInfo, repoContext, selectedDocs } from "./wbs.ts";

export type FpMeasureTrigger = "initial" | "update" | "backfill";

/**
 * 数え直しに使う AI の利用料の上限（これまでの合計。2026-11-26 に $3、11-27 に $5 へ。運営者が決めた当面の値）。
 * 次の1回で超えそうなら（これまでの1回あたりの最大を見込む）、数えずに skipped（cap）にする
 */
export const FP_MEASURE_CAP_MICRO = 5_000_000;
/** まだ1回も数えていないときに見込む、1回あたりの利用料（WBS の読み込みの最大に合わせる） */
const FIRST_CALL_RESERVE_MICRO = 500_000;

/** 上限の中で、もう1回数えられるか */
async function withinFpCap(db: D1Database): Promise<boolean> {
  const r = await first<{ spent: number | null; biggest: number | null }>(
    db,
    "SELECT SUM(cost_micro) AS spent, MAX(cost_micro) AS biggest FROM llm_usage WHERE purpose = 'fp_measure'",
  );
  return (r?.spent ?? 0) + (r?.biggest ?? FIRST_CALL_RESERVE_MICRO) <= FP_MEASURE_CAP_MICRO;
}

/** 数え直しを積む。同じプロジェクトでまだ始まっていないものがあれば、重ねて積まない */
export async function queueFpMeasure(env: Env, projectId: string, trigger: FpMeasureTrigger, now: string): Promise<boolean> {
  if (!estimatesEnabled(env)) return false;
  const waiting = await first<{ id: string }>(env.DB, "SELECT id FROM fp_measurements WHERE project_id = ? AND status = 'queued' LIMIT 1", projectId);
  if (waiting !== null) return false;
  const id = newId();
  await run(
    env.DB,
    "INSERT INTO fp_measurements (id, project_id, method_version, status, trigger, created_at) VALUES (?, ?, ?, 'queued', ?, ?)",
    id,
    projectId,
    IFPUG_METHOD_VERSION,
    trigger,
    now,
  );
  const job: Job = { type: "fp_measure", measurementId: id };
  await env.JOBS.send(job);
  return true;
}

/**
 * これまでのプロジェクトの数え直しを積む（運営者の画面から）。実績のある（プロンプトを割り当てた機能がある）プロジェクトのうち、
 * 今の方式の版でまだ数えていないものだけ。上限の中で1件ずつ順に数えるよう、仕事は先頭の1件だけ積み、残りは数え終わるたびに次を積む。
 * 実績のある機能が多いプロジェクトから数える。積んだプロジェクトの数を返す
 */
export async function queueFpBackfill(env: Env, now: string): Promise<number> {
  if (!estimatesEnabled(env)) return 0;
  const projects = await all<{ id: string }>(
    env.DB,
    `SELECT p.id FROM projects p
      WHERE p.removed_at IS NULL
        AND EXISTS (SELECT 1 FROM wbs_versions v WHERE v.project_id = p.id AND v.status = 'ok')
        AND NOT EXISTS (SELECT 1 FROM fp_measurements m WHERE m.project_id = p.id AND m.method_version = ? AND m.status IN ('queued', 'running', 'ok'))
        AND EXISTS (SELECT 1 FROM feature_actuals a JOIN wbs_features f ON f.id = a.feature_id WHERE a.project_id = p.id AND f.removed_at IS NULL AND a.turns > 0)
      ORDER BY (SELECT COUNT(*) FROM feature_actuals a JOIN wbs_features f ON f.id = a.feature_id WHERE a.project_id = p.id AND f.removed_at IS NULL AND a.turns > 0) DESC, p.id`,
    IFPUG_METHOD_VERSION,
  );
  if (projects.length === 0) return 0;
  await env.DB.batch(
    projects.map((p) =>
      env.DB.prepare("INSERT INTO fp_measurements (id, project_id, method_version, status, trigger, created_at) VALUES (?, ?, ?, 'queued', 'backfill', ?)").bind(
        newId(),
        p.id,
        IFPUG_METHOD_VERSION,
        now,
      ),
    ),
  );
  await sendNextBackfill(env);
  return projects.length;
}

/** 積んである数え直し（backfill）の次の1件の仕事を積む。積んだ順（rowid）に */
async function sendNextBackfill(env: Env): Promise<void> {
  const next = await first<{ id: string }>(env.DB, "SELECT id FROM fp_measurements WHERE trigger = 'backfill' AND status = 'queued' ORDER BY rowid LIMIT 1");
  if (next !== null) await env.JOBS.send({ type: "fp_measure", measurementId: next.id });
}

/** 数え直す。今の機能の一覧と、今の既定のブランチの文書（WBS と同じ選び方）を渡す。運営者が積んだ数え直しなら、終わったら次を積む */
export async function measureFp(env: Env, measurementId: string, now: string): Promise<void> {
  const m = await first<{ project_id: string; status: string; trigger: string }>(env.DB, "SELECT project_id, status, trigger FROM fp_measurements WHERE id = ?", measurementId);
  if (m?.status !== "queued") return;
  try {
    await measureOne(env, measurementId, m.project_id, now);
  } finally {
    if (m.trigger === "backfill") {
      // 上限に届いたら、残りは数えずに閉じる（上限を上げたら、もう一度積み直す）
      if (!(await withinFpCap(env.DB))) {
        await run(env.DB, "UPDATE fp_measurements SET status = 'skipped', error_kind = 'cap' WHERE trigger = 'backfill' AND status = 'queued'");
      } else {
        await sendNextBackfill(env);
      }
    }
  }
}

async function measureOne(env: Env, measurementId: string, projectId: string, now: string): Promise<void> {
  const finish = async (status: string, fields: { error_kind?: string; model_id?: string; source_commit_sha?: string; wbs_version_id?: string | null } = {}): Promise<void> => {
    await run(
      env.DB,
      `UPDATE fp_measurements SET status = ?, error_kind = COALESCE(?, error_kind), model_id = COALESCE(?, model_id),
         source_commit_sha = COALESCE(?, source_commit_sha), wbs_version_id = COALESCE(?, wbs_version_id) WHERE id = ?`,
      status,
      fields.error_kind ?? null,
      fields.model_id ?? null,
      fields.source_commit_sha ?? null,
      fields.wbs_version_id ?? null,
      measurementId,
    );
  };
  if (!estimatesEnabled(env)) return finish("skipped", { error_kind: "disabled" });
  if (!(await withinFpCap(env.DB))) return finish("skipped", { error_kind: "cap" });
  if (!(await withinAiBudget(env, projectId, now, "openai"))) return finish("failed", { error_kind: "budget" });
  const ctx = await repoContext(env, projectId);
  if (ctx === null) return finish("failed", { error_kind: "no_project" });
  await run(env.DB, "UPDATE fp_measurements SET status = 'running' WHERE id = ?", measurementId);
  try {
    const rows = await all<{ id: string; name_enc: string; description_enc: string | null }>(
      env.DB,
      "SELECT id, name_enc, description_enc FROM wbs_features WHERE project_id = ? AND removed_at IS NULL ORDER BY ordinal",
      projectId,
    );
    const version = await first<{ id: string }>(env.DB, "SELECT id FROM wbs_versions WHERE project_id = ? AND status = 'ok' ORDER BY created_at DESC LIMIT 1", projectId);
    if (rows.length === 0) return finish("skipped", { error_kind: "no_features", wbs_version_id: version?.id ?? null });
    const features = await Promise.all(
      rows.map(async (f) => ({
        id: f.id,
        name: await decrypt(env.ENCRYPTION_KEY, f.name_enc),
        description: f.description_enc === null ? "" : await decrypt(env.ENCRYPTION_KEY, f.description_enc),
      })),
    );
    const head = await headInfo(ctx);
    const sel = await selectedDocs(ctx, head.sha);
    if (sel.empty) return finish("skipped", { error_kind: "no_docs", source_commit_sha: head.sha, wbs_version_id: version?.id ?? null });
    const { value, modelId } = await askJson(
      env,
      projectId,
      {
        instructions: IFPUG_INSTRUCTIONS,
        docs: sel.docs.map((d) => ({ path: d.path, text: d.text })),
        prompt: ifpugPrompt(features),
        cacheKey: `wbs:${projectId}`,
        schema: IFPUG_JSON_SCHEMA,
      },
      (v) => ifpugOutputSchema.parse(v),
      now,
      { purpose: "fp_measure", versionId: version?.id ?? null },
    );
    const { features: counts } = countByFeature(
      features.map((f) => f.id),
      value,
    );
    const statements = await Promise.all(
      counts.map(async (c) =>
        env.DB.prepare(
          "INSERT OR REPLACE INTO feature_fp_counts (measurement_id, feature_id, ei, eo, eq, ilf, eif, fp, detail_enc, screens, design_level) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        ).bind(measurementId, c.featureId, c.ei, c.eo, c.eq, c.ilf, c.eif, c.fp, await encrypt(env.ENCRYPTION_KEY, JSON.stringify(c.elements)), c.screens, c.designLevel),
      ),
    );
    if (statements.length > 0) await env.DB.batch(statements);
    await finish("ok", { model_id: modelId, source_commit_sha: head.sha, wbs_version_id: version?.id ?? null });
  } catch (err) {
    const kind = err instanceof LlmError ? `llm_${err.status}` : err instanceof Error ? err.message.slice(0, 40) : "unknown";
    await finish("failed", { error_kind: kind });
  }
}
