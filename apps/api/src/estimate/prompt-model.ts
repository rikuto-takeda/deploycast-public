/**
 * プロンプト回数で見積もる（ADR 0025）。数える単位は機能。
 *
 * - AI コスト ＝ X回 × 1回あたりの AI コスト（トークン × 単価の実績の平均。キャッシュの単価も入る）
 * - 監督工数 ＝ X回 × 1回あたりの監督時間（返答が終わってから次のプロンプトまで。30分を超える間は除く。ADR 0010 §5）
 * - X回は複雑度（A／B／C。FP の区切り。estimate/complexity.ts）ごと。確定した機能の実績が5件たまるまでは仮の値（3／6／12）
 * - 1回あたりの値は、このプロジェクトのプロンプトが20回以上あればその値、なければ全体の値。監督時間はそれもなければ仮の値（0.5時間）
 * 画面の数字（あといくら・EVM・あと何日）はこの見積もりを使う。AI が要件定義書から出した見積もり（トークン・分）は研究で比べるために残す
 */
import { all, first } from "../db.ts";
import { type ComplexityClass, complexityClass } from "./complexity.ts";
import { fpOf } from "./gamma.ts";

/** 見積もり方の版。仮の値・しきい値を変えたら上げる */
export const PROMPT_MODEL_VERSION = "2026-10-10.1";
/** X回の仮の値（実績がたまるまで） */
export const PRIOR_PROMPTS: Record<ComplexityClass, number> = { A: 3, B: 6, C: 12 };
/** 1回あたりの監督時間の仮の値（秒） */
export const PRIOR_SUPERVISE_SECONDS = 1800;
/** X回を実績に置きかえるのに要る、その区分の確定した機能の数 */
export const MIN_CLASS_SAMPLES = 5;
/** 1回あたりの値を、このプロジェクト（または全体）の実績で出すのに要るプロンプトの回数 */
export const MIN_TURNS = 20;
/** FP がなく区分が分からない機能は、真ん中の区分として数える */
const DEFAULT_CLASS: ComplexityClass = "B";

export interface PromptRates {
  /** 区分ごとの X回。source：actual（確定した機能の平均）／ prior（仮の値） */
  prompts: Record<ComplexityClass, { value: number; source: "actual" | "prior"; n: number }>;
  /** 1回あたりの AI コスト（マイクロドル）。実績がなければ null（AI が出した見積もりで代える） */
  costPerPromptMicro: number | null;
  costSource: "project" | "all" | null;
  /** 1回あたりの監督時間（秒） */
  supervisePerPromptSeconds: number;
  superviseSource: "project" | "all" | "prior";
  /** 1回あたりの AI が動いた時間（秒）。あと何日に使う。実績がなければ null（0 として数える） */
  aiSecondsPerPrompt: number | null;
}

export interface FeaturePromptEstimate {
  cls: ComplexityClass;
  prompts: number;
  /** AI コスト。1回あたりの実績がなければ null */
  aiMicro: number | null;
  superviseSeconds: number;
  /** 作業時間（AI が動いた時間 ＋ 監督時間）。あと何日に使う */
  workSeconds: number;
}

/** 1機能の見積もり */
export function estimateFeature(fp: number | null, r: PromptRates): FeaturePromptEstimate {
  const cls = complexityClass(fp) ?? DEFAULT_CLASS;
  const prompts = r.prompts[cls].value;
  return {
    cls,
    prompts,
    aiMicro: r.costPerPromptMicro === null ? null : Math.round(prompts * r.costPerPromptMicro),
    superviseSeconds: Math.round(prompts * r.supervisePerPromptSeconds),
    workSeconds: Math.round(prompts * (r.supervisePerPromptSeconds + (r.aiSecondsPerPrompt ?? 0))),
  };
}

type Sums = { turns: number | null; cost_turns: number | null; cost: number | null; sup: number | null; sup_turns: number | null; ai: number | null; ai_turns: number | null };

// 1回あたりのコストは、金額が分かっているセッションのプロンプトの数で割る（前の記録で cost_turns がなければ turns）
const SUMS = `SELECT SUM(turns) AS turns, SUM(COALESCE(cost_turns, turns)) AS cost_turns, SUM(cost_micro) AS cost,
    SUM(CASE WHEN supervise_seconds IS NOT NULL THEN supervise_seconds END) AS sup,
    SUM(CASE WHEN supervise_seconds IS NOT NULL THEN turns END) AS sup_turns,
    SUM(CASE WHEN ai_seconds IS NOT NULL THEN ai_seconds END) AS ai,
    SUM(CASE WHEN ai_seconds IS NOT NULL THEN turns END) AS ai_turns
  FROM feature_actuals WHERE turns > 0`;

/** 見積もりに使う値を、機能ごとの実績（feature_actuals）から出す */
export async function promptRates(db: D1Database, projectId: string): Promise<PromptRates> {
  const [finalized, own, overall] = await Promise.all([
    all<{ fp_ei: number | null; fp_eo: number | null; fp_eq: number | null; fp_ilf: number | null; fp_eif: number | null; fp_complexity: string | null; turns: number }>(
      db,
      `SELECT f.fp_ei, f.fp_eo, f.fp_eq, f.fp_ilf, f.fp_eif, f.fp_complexity, a.turns
         FROM feature_actuals a JOIN wbs_features f ON f.id = a.feature_id
        WHERE f.finalized_at IS NOT NULL AND a.turns > 0`,
    ),
    first<Sums>(db, `${SUMS} AND project_id = ?`, projectId),
    first<Sums>(db, SUMS),
  ]);
  const byClass: Record<ComplexityClass, number[]> = { A: [], B: [], C: [] };
  for (const r of finalized) {
    const cls = complexityClass(fpOf({ ...r, id: "", project_id: "", domain: null, story_points: null }) || null);
    if (cls !== null) byClass[cls].push(r.turns);
  }
  const prompts = Object.fromEntries(
    (["A", "B", "C"] as const).map((c) => {
      const xs = byClass[c];
      return [c, xs.length >= MIN_CLASS_SAMPLES ? { value: xs.reduce((a, b) => a + b, 0) / xs.length, source: "actual" as const, n: xs.length } : { value: PRIOR_PROMPTS[c], source: "prior" as const, n: xs.length }];
    }),
  ) as PromptRates["prompts"];

  const pick = (get: (s: Sums) => [number | null, number | null]): { value: number; source: "project" | "all" } | null => {
    for (const [s, source] of [[own, "project"], [overall, "all"]] as const) {
      if (s === null) continue;
      const [sum, n] = get(s);
      if (sum !== null && n !== null && n >= MIN_TURNS && sum >= 0) return { value: sum / n, source };
    }
    return null;
  };
  const cost = pick((s) => [s.cost, s.cost_turns]);
  const sup = pick((s) => [s.sup, s.sup_turns]);
  const ai = pick((s) => [s.ai, s.ai_turns]);
  return {
    prompts,
    costPerPromptMicro: cost === null ? null : cost.value,
    costSource: cost?.source ?? null,
    supervisePerPromptSeconds: sup?.value ?? PRIOR_SUPERVISE_SECONDS,
    superviseSource: sup?.source ?? "prior",
    aiSecondsPerPrompt: ai?.value ?? null,
  };
}

/**
 * 日ごとの監督時間（日本時間の日付）。返答が終わってから、同じセッションの次のプロンプトまで（30分を超える間は除く）。
 * 返答が終わった日に数える。EVM の人の時間の実績（AC）に使う
 */
export async function dailySupervision(db: D1Database, projectId: string): Promise<{ date: string; seconds: number }[]> {
  const rows = await all<{ d: string; secs: number }>(
    db,
    `SELECT date(ended_at, '+9 hours') AS d, SUM(gap) AS secs FROM (
        SELECT t.ended_at,
               (julianday(LEAD(t.started_at) OVER (PARTITION BY t.session_id ORDER BY t.turn_index)) - julianday(t.ended_at)) * 86400 AS gap
          FROM session_turns t JOIN sessions s ON s.id = t.session_id
         WHERE s.project_id = ?
      ) WHERE ended_at IS NOT NULL AND gap IS NOT NULL AND gap >= 0 AND gap <= 1800 GROUP BY d`,
    projectId,
  );
  return rows.map((r) => ({ date: r.d, seconds: Math.round(r.secs) }));
}
