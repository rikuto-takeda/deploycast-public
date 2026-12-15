/**
 * やり直しの候補のプロンプトを分類する入口（ADR 0015）。
 *
 * - 文章は Jev に渡したらすぐ捨てる。D1・R2・キュー・ログには残さない（ingest のように R2 に置かない）
 * - 残すのはターンごとの分類・確信度・候補になった理由・モデルの版だけ
 * - セッションがまだ保存されていなければ 409（CLI は次の hook で送り直す）
 * - セッションがまだリポジトリに結びついていなければ 409。あとで結びつく（リポジトリの登録・アクセスの確認し直し）ことがあるので、
 *   受け付けたことにすると CLI が文章を消し、分類が二度とできなくなる。文章は CLI が手元に最大7日持って送り直す（サーバーには残さない）
 * - Jev が失敗したら 503、AI の月ごとの上限を超えたら 503（どちらも CLI に送り直してもらう。分類済みのターンは次回飛ばす）
 * - 分類そのものを止めている（Jev の鍵がない）ときだけ、分類せずに受け付ける
 */
import { promptIntentRequestSchema } from "@deploycast/shared";
import { Hono } from "hono";
import { all, first } from "../db.ts";
import { linkingEnabled } from "../estimate/link.ts";
import { nowIso } from "../lib/time.ts";
import { withinAiBudget } from "../llm/budget.ts";
import { classifyIntent, INTENT_PROMPT_VERSION } from "../llm/jev.ts";
import { recordLlmUsage } from "../llm/usage.ts";
import { ingestKey } from "../lib/ingest-key.ts";

const MAX_BODY_BYTES = 128 * 1024;

export const promptIntents = new Hono<{ Bindings: Env }>();

promptIntents.post("/v1/prompt-intents", async (c) => {
  const apiKey = await ingestKey(c.env.DB, c.req.header("authorization"));
  if (apiKey === null) return c.json({ error: "unauthorized" }, 401);
  if (!(await c.env.INGEST_LIMITER.limit({ key: apiKey.id })).success) return c.json({ error: "rate_limited" }, 429);

  const text = await c.req.text();
  if (text.length > MAX_BODY_BYTES) return c.json({ error: "payload_too_large" }, 413);
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return c.json({ error: "invalid_json" }, 400);
  }
  const parsed = promptIntentRequestSchema.safeParse(json);
  if (!parsed.success) return c.json({ error: "invalid_request" }, 400);
  const { sessionId, items } = parsed.data;

  // 他のユーザーのセッションには書かない
  const session = await first<{ project_id: string | null }>(c.env.DB, "SELECT project_id FROM sessions WHERE id = ? AND user_id = ?", sessionId, apiKey.user_id);
  if (session === null) return c.json({ error: "session_not_ready" }, 409);
  if (!linkingEnabled(c.env)) return c.json({ classified: 0 }, 200);
  if (session.project_id === null) return c.json({ error: "project_not_ready" }, 409);
  const projectId = session.project_id;

  const done = new Set(
    (await all<{ turn_index: number }>(c.env.DB, "SELECT turn_index FROM turn_intents WHERE session_id = ?", sessionId)).map((r) => r.turn_index),
  );
  let classified = 0;
  for (const item of items) {
    if (done.has(item.turnIndex)) continue;
    const now = nowIso();
    if (!(await withinAiBudget(c.env, projectId, now, "jev"))) return c.json({ error: "ai_budget_exceeded", classified }, 503);
    let result: Awaited<ReturnType<typeof classifyIntent>>;
    try {
      result = await classifyIntent(c.env.TYPESAFE_API_KEY, item.text);
    } catch {
      return c.json({ error: "classifier_unavailable", classified }, 503);
    }
    await recordLlmUsage(c.env.DB, {
      projectId,
      purpose: "intent",
      modelId: result.modelId,
      inputTokens: result.inputTokens,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costMicro: result.costMicro,
      createdAt: now,
    });
    await c.env.DB.prepare(
      `INSERT OR REPLACE INTO turn_intents (session_id, turn_index, intent, confidence, trigger, model_id, prompt_version, classified_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(sessionId, item.turnIndex, result.intent, result.confidence, item.trigger, result.modelId, INTENT_PROMPT_VERSION, now)
      .run();
    classified += 1;
  }
  return c.json({ classified }, 200);
});
