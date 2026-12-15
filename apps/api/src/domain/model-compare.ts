/**
 * モデル別の比較予測（有料。要件定義書 §3.2・§8）：残りの機能を別のモデルで作ったら、いくらかかりそうか。
 * - 残りのトークン数は「あといくら」と同じ（残りの機能の見積もり ÷ CPI）。
 * - 入力のうちキャッシュの読み込み・書き込みの割合は、このプロジェクトの実績と同じとみなす（モデルごとのキャッシュの単価で計算する）
 * - モデルが変わるとトークン数も変わる。みんなの実績から求めた γ（1 FP あたりのトークン）がモデルごとにあれば、その比でトークン数を直す。
 *   なければ「同じトークン数と仮定」と明記する
 */
import { findPrice } from "@deploycast/shared";
import { all, first } from "../db.ts";

/** 比べるモデル（その時点の主なモデル。単価表にないものは出さない） */
export const COMPARE_MODELS = ["claude-fable-5-1", "claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-4-5", "gpt-6.1-sol", "gpt-5.3-codex"] as const;

export interface ModelCompareRow {
  modelId: string;
  remainingMicro: number;
  /** トークン数を、みんなの実績（γ）の比で直したか */
  basis: "crowd_gamma" | "same_tokens";
  current: boolean;
}

export async function compareModels(db: D1Database, projectId: string, remainingTokens: { in: number; out: number }, now: string): Promise<ModelCompareRow[]> {
  const usage = await first<{ fresh: number | null; cr: number | null; w5: number | null; w1: number | null }>(
    db,
    `SELECT SUM(u.tokens_in) AS fresh, SUM(u.tokens_cache_read) AS cr, SUM(u.tokens_cache_write_5m) AS w5, SUM(u.tokens_cache_write_1h) AS w1
       FROM session_usage u JOIN sessions s ON s.id = u.session_id WHERE s.project_id = ?`,
    projectId,
  );
  const main = await first<{ model_id: string }>(
    db,
    `SELECT u.model_id FROM session_usage u JOIN sessions s ON s.id = u.session_id WHERE s.project_id = ?
      GROUP BY u.model_id ORDER BY SUM(COALESCE(u.cost_microusd, 0)) DESC LIMIT 1`,
    projectId,
  );
  const fresh = usage?.fresh ?? 0;
  const cr = usage?.cr ?? 0;
  const w5 = usage?.w5 ?? 0;
  const w1 = usage?.w1 ?? 0;
  const totalIn = fresh + cr + w5 + w1;
  // 実績がなければ、入力はすべて通常の単価とみなす
  const share = totalIn === 0 ? { fresh: 1, cr: 0, w5: 0, w1: 0 } : { fresh: fresh / totalIn, cr: cr / totalIn, w5: w5 / totalIn, w1: w1 / totalIn };

  // モデルごとの γ（単純・FP、入力＋出力）。全体の版のうち新しいもの
  const gammas = await all<{ group_key: string; g: number }>(
    db,
    `SELECT g.group_key, g.gamma_in + g.gamma_out AS g FROM gamma_versions g
      WHERE g.kind = 'simple' AND g.unit = 'fp' AND g.group_key LIKE 'model:%'
        AND g.computed_at = (SELECT MAX(x.computed_at) FROM gamma_versions x WHERE x.kind = g.kind AND x.unit = g.unit AND x.group_key = g.group_key)`,
  );
  const gammaOf = new Map(gammas.map((r) => [r.group_key.slice("model:".length), r.g]));
  const baseGamma = main === null ? undefined : gammaOf.get(main.model_id);

  const at = new Date(now);
  const rows: ModelCompareRow[] = [];
  const models = [...new Set([...(main === null ? [] : [main.model_id]), ...COMPARE_MODELS])];
  for (const m of models) {
    const p = findPrice(m, at);
    if (p === null) continue;
    const g = gammaOf.get(m);
    const factor = baseGamma !== undefined && g !== undefined && baseGamma > 0 ? g / baseGamma : 1;
    const tin = remainingTokens.in * factor;
    const tout = remainingTokens.out * factor;
    const inPrice = share.fresh * p.inputPerMtok + share.cr * p.cacheReadPerMtok + share.w5 * p.cacheWrite5mPerMtok + share.w1 * p.cacheWrite1hPerMtok;
    rows.push({
      modelId: m,
      remainingMicro: Math.round((tin * inPrice + tout * p.outputPerMtok) / 1_000_000),
      basis: factor !== 1 ? "crowd_gamma" : "same_tokens",
      current: main !== null && m === main.model_id,
    });
  }
  return rows.sort((a, b) => a.remainingMicro - b.remainingMicro);
}

/**
 * みんなの実績（γ）からの見積もり（有料。§8）：まだ終わっていない機能の、単純な γ × FP の見積もりの合計。
 * γ が出るまで（確定した機能が10件たまるまで）は null。ACEM の検証のため、出すかどうかは SHOW_CROWD_ESTIMATE で決める（ADR 0011）
 */
export async function crowdEstimate(db: D1Database, projectId: string, openFeatureIds: string[]): Promise<{ micro: number; features: number } | null> {
  if (openFeatureIds.length === 0) return null;
  const rows = await all<{ feature_id: string; c: number | null }>(
    db,
    `SELECT e.feature_id, e.est_cost_micro AS c FROM feature_estimates e
      WHERE e.method = 'fp_simple' AND e.feature_id IN (SELECT value FROM json_each(?))
        AND e.estimated_at = (SELECT MAX(x.estimated_at) FROM feature_estimates x WHERE x.feature_id = e.feature_id AND x.method = 'fp_simple')`,
    JSON.stringify(openFeatureIds),
  );
  const priced = rows.filter((r) => r.c !== null);
  if (priced.length === 0) return null;
  void projectId;
  return { micro: priced.reduce((a, r) => a + (r.c ?? 0), 0), features: priced.length };
}
