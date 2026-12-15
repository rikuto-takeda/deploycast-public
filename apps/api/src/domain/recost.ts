/**
 * 単価が見つからず金額が空（NULL）のままのセッションを、今の単価表で計算し直す（毎日の集計の前に呼ぶ）。
 * 単価表はコードの中にあり、足すのはデプロイのとき。保存の時点で単価がなかったモデルも、あとで単価を足せば金額が出る。
 * 単価はこれまでどおりセッションの開始日のものを使う（日付で版を分けた単価表。過去の値を書き換えない）。
 * 1つでも単価のないモデルが残るセッションは、これまでどおり NULL のまま（一部だけ足して少なく見せない）
 */
import { costMicroUsd, type PricingTier } from "@deploycast/shared";
import { all } from "../db.ts";

/** 1日に計算し直すセッションの数の上限 */
export const RECOST_SESSIONS_PER_RUN = 1000;

interface UsageRow {
  session_id: string;
  started_at: string;
  model_id: string;
  speed: string;
  inference_geo: string;
  tokens_in: number;
  tokens_out: number;
  tokens_cache_read: number;
  tokens_cache_write_5m: number;
  tokens_cache_write_1h: number;
  cost_microusd: number | null;
}

/** 計算し直して金額が出たセッションの数を返す */
export async function recostMissingPrices(db: D1Database): Promise<number> {
  const rows = await all<UsageRow>(
    db,
    `SELECT u.session_id, s.started_at, u.model_id, u.speed, u.inference_geo, u.tokens_in, u.tokens_out, u.tokens_cache_read,
            u.tokens_cache_write_5m, u.tokens_cache_write_1h, u.cost_microusd
       FROM session_usage u JOIN sessions s ON s.id = u.session_id
      WHERE u.session_id IN (
        SELECT id FROM sessions WHERE cost_microusd_equiv IS NULL AND usage_status <> 'parse_failed'
         ORDER BY started_at DESC LIMIT ?)`,
    RECOST_SESSIONS_PER_RUN,
  );
  const bySession = new Map<string, UsageRow[]>();
  for (const r of rows) bySession.set(r.session_id, [...(bySession.get(r.session_id) ?? []), r]);
  const stmts: D1PreparedStatement[] = [];
  let fixed = 0;
  for (const [sessionId, usage] of bySession) {
    const costs = usage.map((u) =>
      costMicroUsd(
        {
          inputTokens: u.tokens_in,
          outputTokens: u.tokens_out,
          cacheReadTokens: u.tokens_cache_read,
          cacheWrite5mTokens: u.tokens_cache_write_5m,
          cacheWrite1hTokens: u.tokens_cache_write_1h,
        },
        u.model_id,
        new Date(u.started_at),
        { tier: u.speed as PricingTier, inferenceGeo: u.inference_geo === "" ? null : u.inference_geo },
      ),
    );
    usage.forEach((u, i) => {
      const c = costs[i];
      if (c != null && u.cost_microusd === null)
        stmts.push(
          db
            .prepare("UPDATE session_usage SET cost_microusd = ? WHERE session_id = ? AND model_id = ? AND speed = ? AND inference_geo = ?")
            .bind(c, sessionId, u.model_id, u.speed, u.inference_geo),
        );
    });
    if (costs.every((c) => c != null)) {
      stmts.push(db.prepare("UPDATE sessions SET cost_microusd_equiv = ? WHERE id = ? AND cost_microusd_equiv IS NULL").bind(costs.reduce<number>((a, c) => a + (c ?? 0), 0), sessionId));
      fixed += 1;
    }
  }
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
  return fixed;
}
