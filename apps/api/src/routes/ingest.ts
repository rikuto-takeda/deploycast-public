/**
 * 収集API。送信専用キーで認証し、検証して R2 に置き、キューに入れてすぐ 202 を返す。
 * 重い処理（保存・紐付け）はキューで行う。
 */
import { ingestRequestSchema, type SessionSnapshot } from "@deploycast/shared";
import { Hono } from "hono";
import { run } from "../db.ts";
import { ingestKey } from "../lib/ingest-key.ts";
import { addSeconds, nowIso } from "../lib/time.ts";
import type { Job } from "../queue/messages.ts";
import { promptIntents } from "./prompt-intents.ts";

/** 本文の上限。長いセッションの累計（ターンやコミットの統計）でも1件は送れるよう、余裕を持たせる */
const MAX_BODY_BYTES = 5 * 1024 * 1024;

export const ingest = new Hono<{ Bindings: Env }>();

ingest.post("/v1/ingest", async (c) => {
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
  const parsed = ingestRequestSchema.safeParse(json);
  if (!parsed.success) return c.json({ error: "invalid_request" }, 400);

  const now = nowIso();
  const r2Keys: string[] = [];
  for (const snapshot of parsed.data.sessions) {
    // 同じものの再送も、もう一度キューに入れる。前回 R2 に置いたあとキューへの送信に失敗していると、
    // これが D1 に入る最後の機会になるため。D1 の保存は同じ recordedAt を古いものとして捨てるので、二重には保存しない
    if ((await keepLatest(c.env.RAW, apiKey.user_id, snapshot)) !== "older") r2Keys.push(rawKey(apiKey.user_id, snapshot.sessionId));
  }
  if (r2Keys.length > 0) {
    const job: Job = { type: "ingest", userId: apiKey.user_id, apiKeyId: apiKey.id, r2Keys, receivedAt: now };
    await c.env.JOBS.send(job);
  }

  // 最終使用日時の書き込みは1時間に1回まで（D1 の書き込みを節約）
  if (apiKey.last_used_at === null || apiKey.last_used_at < addSeconds(now, -3600)) {
    await run(c.env.DB, "UPDATE api_keys SET last_used_at = ? WHERE id = ?", now, apiKey.id);
  }
  return c.json({ accepted: parsed.data.sessions.length }, 202);
});

// プロンプトの分類（ADR 0015）。同じ送信専用キーで受ける
ingest.route("/", promptIntents);

/** 生データの置き場所。ユーザーごとに分けるので、他のユーザーが上書きすることはない */
export function rawKey(userId: string, sessionId: string): string {
  return `sessions/${userId}/${encodeURIComponent(sessionId)}.json`;
}

/**
 * 生データ（検証済みの数値メタデータ）を R2 に残す（要件定義書 §5.1）。
 * 送信データはセッション開始からの累計なので、セッションごとに最新の1件だけを上書きで持てば、いつでも計算し直せる。
 * 再送などで古いものが後から届いた場合は上書きしない。
 * 上書きしたら "written"、同じ recordedAt のものがもうあれば "same"（同じものの再送）、もっと新しいものがあれば "older"
 */
async function keepLatest(bucket: R2Bucket, userId: string, snapshot: SessionSnapshot): Promise<"written" | "same" | "older"> {
  const key = rawKey(userId, snapshot.sessionId);
  const existing = await bucket.head(key);
  const existingRecordedAt = existing?.customMetadata?.["recordedAt"];
  if (existingRecordedAt !== undefined && existingRecordedAt > snapshot.recordedAt) return "older";
  if (existingRecordedAt === snapshot.recordedAt) return "same";
  await bucket.put(key, JSON.stringify(snapshot), {
    httpMetadata: { contentType: "application/json" },
    customMetadata: { recordedAt: snapshot.recordedAt },
  });
  return "written";
}
