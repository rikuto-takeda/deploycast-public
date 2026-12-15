/**
 * モデル単価表と、API換算コストの計算。
 *
 * - 単価は「マイクロドル / 100万トークン」の整数で持つ（$4/MTok → 4_000_000）
 * - 単価は effective_from（UTCの日付）で版管理する。過去のセッションは、その時点の単価で再計算できる
 * - 単価が見つからないモデル・日付のコストは 0 ではなく null を返す（集計で 0 円扱いしないため）
 *
 * 出典：https://platform.claude.com/docs/en/about-claude/pricing（2026-10-06確認）、
 *       https://developers.openai.com/api/docs/pricing（Codex で使う OpenAI のモデル。2026-10-08確認）、
 *       https://aistudio.google.com/docs/pricing（Antigravity で使う Gemini のモデル。2026-12-15確認。ADR 0037）
 * 更新は公式料金ページを見て、このファイルへの PR で行う（要件定義書 §4.2）。
 */

export type PricingTier = "standard" | "fast";

export interface PriceEntry {
  modelId: string;
  /** この日（UTC、YYYY-MM-DD）以降のセッションに適用する */
  effectiveFrom: string;
  tier: PricingTier;
  inputPerMtok: number;
  outputPerMtok: number;
  cacheReadPerMtok: number;
  cacheWrite5mPerMtok: number;
  cacheWrite1hPerMtok: number;
  sourceUrl: string;
}

const ANTHROPIC_PRICING_URL = "https://platform.claude.com/docs/en/about-claude/pricing";

/** USD/MTok をマイクロドル/MTok の整数にする */
function usd(perMtok: number): number {
  return Math.round(perMtok * 1_000_000);
}

function anthropic(
  modelId: string,
  input: number,
  output: number,
  cacheRead: number,
  cacheWrite5m: number,
  cacheWrite1h: number,
  tier: PricingTier = "standard",
): PriceEntry {
  return {
    modelId,
    effectiveFrom: "2026-10-06",
    tier,
    inputPerMtok: usd(input),
    outputPerMtok: usd(output),
    cacheReadPerMtok: usd(cacheRead),
    cacheWrite5mPerMtok: usd(cacheWrite5m),
    cacheWrite1hPerMtok: usd(cacheWrite1h),
    sourceUrl: ANTHROPIC_PRICING_URL,
  };
}

/**
 * Fast mode の単価。公式ページに記載があるのは input / output だけなので、
 * キャッシュ単価にも同じ倍率がかかると仮定している（要確認）。
 */
function anthropicFast(base: PriceEntry, input: number, output: number): PriceEntry {
  const ratio = usd(input) / base.inputPerMtok;
  return {
    ...base,
    tier: "fast",
    inputPerMtok: usd(input),
    outputPerMtok: usd(output),
    cacheReadPerMtok: Math.round(base.cacheReadPerMtok * ratio),
    cacheWrite5mPerMtok: Math.round(base.cacheWrite5mPerMtok * ratio),
    cacheWrite1hPerMtok: Math.round(base.cacheWrite1hPerMtok * ratio),
  };
}

const OPENAI_PRICING_URL = "https://developers.openai.com/api/docs/pricing";

/**
 * OpenAI のモデル（Codex）。キャッシュの書き込みは1種類なので 5分の欄に入れる。
 * 27万2千トークンを超える入力の割増（入力・キャッシュ2倍、出力1.5倍）は、まだ表していない（要対応）
 */
function openai(modelId: string, input: number, output: number, cachedInput: number, cacheWrite: number): PriceEntry {
  return {
    modelId,
    effectiveFrom: "2026-10-08",
    tier: "standard",
    inputPerMtok: usd(input),
    outputPerMtok: usd(output),
    cacheReadPerMtok: usd(cachedInput),
    cacheWrite5mPerMtok: usd(cacheWrite),
    cacheWrite1hPerMtok: usd(cacheWrite),
    sourceUrl: OPENAI_PRICING_URL,
  };
}

const GOOGLE_PRICING_URL = "https://aistudio.google.com/docs/pricing";

/**
 * Google のモデル（Antigravity。ADR 0037）。Standard の値。出力の単価は思考トークンを含む。
 * キャッシュは暗黙のキャッシュの読み込みだけで、書き込みの料金はない（2027-01-12 からの書き込みの料金はまだ表していない）
 */
function google(modelId: string, input: number, output: number, cacheRead: number, effectiveFrom = "2026-12-01"): PriceEntry {
  return {
    modelId,
    effectiveFrom,
    tier: "standard",
    inputPerMtok: usd(input),
    outputPerMtok: usd(output),
    cacheReadPerMtok: usd(cacheRead),
    cacheWrite5mPerMtok: 0,
    cacheWrite1hPerMtok: 0,
    sourceUrl: GOOGLE_PRICING_URL,
  };
}

const opus55 = anthropic("claude-opus-5-5", 4, 20, 0.2, 5, 8);
const opus5 = anthropic("claude-opus-5", 5, 25, 0.5, 6.25, 10);
const opus48 = anthropic("claude-opus-4-8", 5, 25, 0.5, 6.25, 10);

export const PRICING: readonly PriceEntry[] = [
  anthropic("claude-fable-5-1", 10, 50, 0.25, 12.5, 20),
  anthropic("claude-fable-5", 10, 50, 1, 12.5, 20),
  opus55,
  anthropicFast(opus55, 8, 40),
  opus5,
  anthropicFast(opus5, 10, 50),
  opus48,
  anthropicFast(opus48, 10, 50),
  anthropic("claude-opus-4-7", 5, 25, 0.5, 6.25, 10),
  anthropic("claude-opus-4-6", 5, 25, 0.5, 6.25, 10),
  anthropic("claude-opus-4-5", 5, 25, 0.5, 6.25, 10),
  anthropic("claude-sonnet-5-5", 2, 10, 0.1, 2.5, 4), // キャッシュの読み込みは入力の 0.05 倍（Opus 5.5 と同じ）
  anthropic("claude-sonnet-5", 2, 10, 0.2, 2.5, 4),
  anthropic("claude-sonnet-4-6", 3, 15, 0.3, 3.75, 6),
  anthropic("claude-sonnet-4-5", 3, 15, 0.3, 3.75, 6),
  anthropic("claude-haiku-4-5", 1, 5, 0.1, 1.25, 2),
  openai("gpt-6-astra", 10, 50, 1, 12.5),
  openai("gpt-6.1-sol", 2, 10, 0.1, 2.5),
  openai("gpt-6-sol", 2, 10, 0.2, 2.5),
  openai("gpt-6-luna", 0.1, 0.5, 0.01, 0.125),
  openai("gpt-5.3-codex", 1.75, 14, 0.175, 1.75),
  google("gemini-4-carbon", 4, 20, 0.2),
  google("gemini-4-neon", 3, 15, 0.15),
  google("gemini-4-hydrogen", 1.5, 7.5, 0.075),
  google("gemini-3.8-flash", 0.75, 3.75, 0.075),
  google("gemini-3.8-flash", 1.5, 7.5, 0.15, "2027-01-01"),
];

/** Antigravity のモデル ID の末尾の推論の強さ（`gemini-4-neon-high`・`gemini-4-hydrogen-tiered-high`。ADR 0037） */
const GEMINI_EFFORT = /^(gemini-.+?)-(?:tiered-)?(none|minimal|low|medium|high|xhigh|max)$/;

/** Antigravity のモデル ID から、推論の強さを取り出す。なければ null */
export function geminiEffort(modelId: string): string | null {
  return GEMINI_EFFORT.exec(modelId.trim().toLowerCase())?.[2] ?? null;
}

/**
 * `claude-haiku-4-5-20251001` のような日付付きIDを、日付なしのIDにそろえる。
 * Antigravity の `gemini-4-neon-high` は、推論の強さを外して `gemini-4-neon` にする（単価は強さで変わらない）
 */
export function normalizeModelId(modelId: string): string {
  const id = modelId.trim().toLowerCase().replace(/-\d{8}$/, "");
  return GEMINI_EFFORT.exec(id)?.[1] ?? id;
}

export function findPrice(
  modelId: string,
  at: Date,
  tier: PricingTier = "standard",
  table: readonly PriceEntry[] = PRICING,
): PriceEntry | null {
  const id = normalizeModelId(modelId);
  const day = at.toISOString().slice(0, 10);
  let best: PriceEntry | null = null;
  for (const p of table) {
    if (p.modelId !== id || p.tier !== tier || p.effectiveFrom > day) continue;
    if (best === null || p.effectiveFrom > best.effectiveFrom) best = p;
  }
  return best;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWrite5mTokens: number;
  cacheWrite1hTokens: number;
}

/** 地域指定（inference_geo）の倍率。"us" のときだけ 1.1 倍 */
export function geoMultiplier(inferenceGeo: string | null | undefined): number {
  return inferenceGeo === "us" ? 1.1 : 1;
}

/**
 * API換算コスト（マイクロドル）。単価が見つからなければ null。
 * 思考トークンは output_tokens に含まれて課金されるため、別には足さない。
 */
export function costMicroUsd(
  usage: TokenUsage,
  modelId: string,
  at: Date,
  options: { tier?: PricingTier; inferenceGeo?: string | null; table?: readonly PriceEntry[] } = {},
): number | null {
  const price = findPrice(modelId, at, options.tier ?? "standard", options.table);
  if (price === null) return null;
  // 項目ごとに 100万で割ってから足す（大きなトークン数でも 2^53 を超えないように）
  const perMtok = (tokens: number, priceMicro: number): number => (tokens * priceMicro) / 1_000_000;
  const micro =
    perMtok(usage.inputTokens, price.inputPerMtok) +
    perMtok(usage.outputTokens, price.outputPerMtok) +
    perMtok(usage.cacheReadTokens, price.cacheReadPerMtok) +
    perMtok(usage.cacheWrite5mTokens, price.cacheWrite5mPerMtok) +
    perMtok(usage.cacheWrite1hTokens, price.cacheWrite1hPerMtok);
  return Math.round(micro * geoMultiplier(options.inferenceGeo));
}
