/**
 * MCP サーバーの裏側（要件定義書 §4.5。フェーズ4）。CLI の `deploycast mcp` が、エージェントからの呼び出しをここに送る。
 * - 読み取り用のキー（PC ごと。送信用キーと組）だけで呼べる。送信用キーでは読めない
 * - どのリポジトリかは、CLI が作業フォルダのリモートから作った照合用の値（repoHmac）で決める。見られるのは本人がアクセスできるリポジトリだけ
 * - エージェントの自己申告（着手・自己見積もり・完了・分類）を残す。文章（notes など）は受け取らない
 */
import { DOMAINS, TASK_TYPES } from "@deploycast/shared";
import { type Context, Hono } from "hono";
import { z } from "zod";
import { first, run } from "../db.ts";
import { CLI_UPDATE_TASK, usesOldCli } from "../domain/cli-update.ts";
import { computeDashboard, type ProjectRow } from "../domain/dashboard-data.ts";
import { userFormat } from "../domain/user-settings.ts";
import { readKey } from "../lib/ingest-key.ts";
import { nowIso } from "../lib/time.ts";

export const mcp = new Hono<{ Bindings: Env }>();

const repoBody = z.object({ repoHmac: z.string().regex(/^[0-9a-f]{64}$/) });
const featureBody = repoBody.extend({ feature: z.number().int().min(1).max(10_000), modelId: z.string().max(100).optional() });

async function resolve(env: Env, authorization: string | undefined, body: unknown) {
  const key = await readKey(env.DB, authorization);
  if (key === null) return { error: "unauthorized" as const };
  const parsed = repoBody.safeParse(body);
  if (!parsed.success) return { error: "invalid_request" as const };
  const project = await first<ProjectRow>(
    env.DB,
    `SELECT p.id, p.full_name, p.installation_id FROM user_repo_access a JOIN projects p ON p.id = a.project_id
      WHERE a.user_id = ? AND a.repo_hmac = ? AND p.removed_at IS NULL`,
    key.user_id,
    parsed.data.repoHmac,
  );
  await run(env.DB, "UPDATE api_keys SET last_used_at = ? WHERE id = ?", nowIso(), key.id);
  if (project === null) return { error: "unknown_repository" as const };
  return { key, project };
}

const status = (e: string) => (e === "unauthorized" ? 401 : e === "invalid_request" ? 400 : 404);

/** get_status：ここまでいくら・あといくら・あと何日 */
mcp.post("/v1/mcp/status", async (c) => {
  const r = await resolve(c.env, c.req.header("authorization"), await c.req.json().catch(() => null));
  if ("error" in r) return c.json({ error: r.error }, status(r.error));
  const now = nowIso();
  const [d, f] = await Promise.all([computeDashboard(c.env.DB, r.project, now), userFormat(c.env, r.key.user_id)]);
  return c.json({
    repository: r.project.full_name,
    spent: f.money(d.spentMicro),
    remaining: d.remaining.kind === "ok" ? f.approx(d.remaining.value.micro) : null,
    remainingReason: d.remaining.kind === "ok" ? null : d.remaining.reason,
    daysLeft: d.daysLeft.kind === "ok" ? d.daysLeft.value.calendarDays : null,
    finishOn: d.daysLeft.kind === "ok" ? d.daysLeft.value.finishOn : null,
    featuresDone: d.progress.done,
    featuresTotal: d.progress.done + d.progress.open,
    note: "金額は AI の利用量を API の料金表で換算したものです",
  });
});

/** list_tasks：機能の一覧（番号・名前・状態） */
mcp.post("/v1/mcp/tasks", async (c) => {
  const r = await resolve(c.env, c.req.header("authorization"), await c.req.json().catch(() => null));
  if ("error" in r) return c.json({ error: r.error }, status(r.error));
  const now = nowIso();
  const d = await computeDashboard(c.env.DB, r.project, now, c.env.ENCRYPTION_KEY);
  // この PC の CLI が自動更新のない古い版なら、一覧の先頭に更新のお願いを1行足す。
  // 古い CLI も、作業を始めたときにこの一覧をエージェントに見せるので、運営者が連絡しなくても本人に届く（ADR 0033 §5）
  const notice = (await usesOldCli(c.env.DB, r.key.user_id, now, r.key.device_name)) ? [CLI_UPDATE_TASK] : [];
  return c.json({
    repository: r.project.full_name,
    tasks: [
      ...notice,
      ...[...d.tasks].sort((a, b) => a.number - b.number).map((t) => ({ number: t.number, name: t.title, state: t.state, ...(t.candidate ? { candidate: true } : {}) })),
    ],
  });
});

async function report(c: Context<{ Bindings: Env }>, kind: "declare" | "complete") {
  const raw = (await c.req.json().catch(() => null)) as unknown;
  const r = await resolve(c.env, c.req.header("authorization"), raw);
  if ("error" in r) return c.json({ error: r.error }, status(r.error));
  const schema =
    kind === "declare"
      ? featureBody.extend({ selfEstimateMinutes: z.number().int().min(0).max(100_000).optional(), selfEstimateTokens: z.number().int().min(0).max(10_000_000_000).optional() })
      : featureBody.extend({ taskType: z.enum(TASK_TYPES).optional(), domain: z.enum(DOMAINS).optional() });
  const body = schema.safeParse(raw);
  if (!body.success) return c.json({ error: "invalid_request" }, 400);
  const b = body.data as z.infer<typeof featureBody> & { selfEstimateMinutes?: number; selfEstimateTokens?: number; taskType?: string; domain?: string };
  const feature = await first<{ id: string }>(c.env.DB, "SELECT id FROM wbs_features WHERE project_id = ? AND ordinal = ? AND removed_at IS NULL", r.project.id, b.feature);
  if (feature === null) return c.json({ error: "unknown_task" }, 404);
  const activity = await first<{ n: number }>(c.env.DB, "SELECT sessions AS n FROM feature_actuals WHERE feature_id = ?", feature.id);
  const now = nowIso();
  await run(
    c.env.DB,
    `INSERT INTO agent_reports (user_id, api_key_id, project_id, feature_id, kind, self_minutes, self_tokens, task_type, domain, had_activity, model_id, reported_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    r.key.user_id,
    r.key.id,
    r.project.id,
    feature.id,
    kind,
    b.selfEstimateMinutes ?? null,
    b.selfEstimateTokens ?? null,
    b.taskType ?? null,
    b.domain ?? null,
    (activity?.n ?? 0) > 0 ? 1 : 0,
    b.modelId ?? null,
    now,
  );
  return c.json({ ok: true, task: b.feature, recordedAt: now });
}

/** declare_task：着手の宣言と自己見積もり */
mcp.post("/v1/mcp/declare", (c) => report(c, "declare"));
/** complete_task：完了と分類の自己申告。タスクボードでは「AI が完了を申告」として完了にする */
mcp.post("/v1/mcp/complete", (c) => report(c, "complete"));
