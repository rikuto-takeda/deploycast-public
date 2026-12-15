/**
 * γ（1 FP・1 SP あたりのトークン量）を実績から求め、まだ着手していない機能を見積もる（ADR 0011 §1.1）。ユーザーには見せない。
 *
 * - 最初はデータを集めるだけ。確定した機能が MIN_SAMPLE 件たまったら γ を求める
 * - γ ＝ 実績のトークン ÷ FP（機能ごとの比の中央値）。入力と出力は別々に求める
 * - 単純な γ（全トークン）と、ACEM の γ（1回目の作業のトークン。やり直し係数 RF は別に求める）を並べる
 * - データが増えたら、モデル・分野ごとの γ を使う。件数が少ないグループは全体の γ に寄せる（縮小推定）
 * - 見積もりに使う γ は、その機能の着手より前に確定した機能だけから求めたもの（まだ着手していない機能だけを見積もる）
 * - 全ユーザーの確定した機能を使う
 * - 論文どおりの ACEM（kind = paper。ADR 0032）も並べる：γ は「元のトークンの合計 ÷ 規模の合計」、RF ＝ 1 ＋ r × n、CF ＝ 1 ＋ α × 位置の平均。
 *   SP は中くらいの複雑度（B）の機能だけで γ を出し、複雑度ごとの重み CW を掛ける（論文 §3.5.2・§3.6）
 */
import { costMicroUsd } from "@deploycast/shared";
import { complexityClass } from "./complexity.ts";
import { all, first } from "../db.ts";
import { newId } from "../lib/crypto.ts";
import { unadjustedFp } from "./prompt.ts";

export const GAMMA_METHOD_VERSION = "2026-10-08.1";
/** γ を求めるのに要る、確定した機能の数 */
export const MIN_SAMPLE = 10;
/** 縮小推定の強さ（この件数ぶん、全体の γ を足し合わせる） */
const SHRINK_K = 10;

type Kind = "simple" | "acem" | "paper";
type Unit = "fp" | "sp";

/** 論文どおりの ACEM に使う、機能ごとの値（feature_actuals の paper_base_in など。actuals.ts の FeaturePaper） */
export interface PaperSample {
  baseIn: number;
  rejOutputs: number;
  rejEpisodes: number;
  rejRetries: number;
  cfSxy: number;
  cfSxx: number;
  cfSx: number;
  cfSb: number;
  cfSegments: number;
}

export interface SampleFeature {
  domain: string | null;
  mainModel: string | null;
  fp: number;
  sp: number | null;
  tokensIn: number;
  tokensOut: number;
  baseTokensIn: number;
  baseTokensOut: number;
  baseKnown: boolean;
  /** 記録がない（前の版の実績）ときは省略 */
  paper?: PaperSample | null;
}

export interface GammaRow {
  kind: Kind;
  unit: Unit;
  groupKey: string;
  sampleSize: number;
  gammaIn: number;
  gammaOut: number;
  rf: number | null;
  /** 論文どおりの ACEM だけ：CF と、RF・CF のもとになった値 */
  cf?: number | null;
  paper?: { rejRate: number; retries: number; alpha: number } | null;
}

export function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? (s[m] as number) : ((s[m - 1] as number) + (s[m] as number)) / 2;
}

const sizeOf = (f: SampleFeature, unit: Unit) => (unit === "fp" ? f.fp : (f.sp ?? 0));

/** γ の計算に使える機能。ACEM は1回目の作業のトークンが分かるものだけ。運営者の画面の「あと何件」も同じ条件で数える */
export function gammaPool(sample: SampleFeature[], kind: Kind, unit: Unit): SampleFeature[] {
  const usable = sample.filter((f) => sizeOf(f, unit) > 0 && f.tokensOut > 0);
  if (kind === "simple") return usable;
  const first = usable.filter((f) => f.baseKnown && f.baseTokensOut > 0);
  return kind === "acem" ? first : first.filter((f) => (f.paper?.baseIn ?? 0) > 0);
}

/** γ（全体）の計算に使える機能の数。MIN_SAMPLE 件で計算が始まる */
export function gammaProgress(sample: SampleFeature[]): { kind: Kind; unit: Unit; n: number }[] {
  return (["fp", "sp"] as const).flatMap((unit) => (["simple", "acem", "paper"] as const).map((kind) => ({ kind, unit, n: gammaPool(sample, kind, unit).length })));
}

/** 論文の SP の γ を求めるのに要る、中くらいの複雑度の機能の数（論文 §3.6 Step 1：1つの組み合わせに最低3件） */
export const PAPER_MIN_CELL = 3;

/** 論文どおりの SP の γ に使える、中くらいの複雑度（B）の機能の数。PAPER_MIN_CELL 件で計算する */
export function paperMediumCount(sample: SampleFeature[]): number {
  return gammaPool(sample, "paper", "sp").filter((f) => (complexityClass(f.fp) ?? "B") === "B").length;
}

/**
 * 純粋な計算：論文どおりの ACEM の γ・RF・CF（ADR 0032）。
 * - γ_FP ＝ Σ 元のトークン ÷ Σ FP（§3.6 Step 4。入力と出力は別々に）
 * - γ_SP ＝ 中くらいの複雑度（B）の機能だけで Σ 元のトークン ÷ Σ SP。CW ＝ 複雑度ごとの元のトークンの平均 ÷ B の平均（§3.5.2・Step 4）
 * - RF ＝ 1 ＋ r × n（式6）。r ＝ 却下の回数 ÷ 元の出力の数、n ＝ 再試行のターン ÷ 却下の回数
 * - CF ＝ 1 ＋ α × 位置の平均（式7 を機能の単位にしたもの）。α は区間ごとの「入力 − 元の入力 ＝ α × 位置 × 元の入力」を、トークンの量で
 *   最小二乗で当てる（負なら 0）。位置の平均は元の入力で重みを付ける（論文 §3.6 Step 3「トークンの量を位置に回帰させる」）
 */
export function computePaperGammas(sample: SampleFeature[]): GammaRow[] {
  const rows: GammaRow[] = [];
  const sum = (fs: SampleFeature[], v: (f: SampleFeature) => number) => fs.reduce((a, f) => a + v(f), 0);
  const p = (f: SampleFeature) => f.paper as PaperSample;
  for (const unit of ["fp", "sp"] as const) {
    const pool = gammaPool(sample, "paper", unit);
    if (pool.length < MIN_SAMPLE) continue;
    const episodes = sum(pool, (f) => p(f).rejEpisodes);
    const outputs = sum(pool, (f) => p(f).rejOutputs);
    const rejRate = outputs > 0 ? episodes / outputs : 0;
    const retries = episodes > 0 ? sum(pool, (f) => p(f).rejRetries) / episodes : 0;
    const sxx = sum(pool, (f) => p(f).cfSxx);
    const alpha = sxx > 0 ? Math.max(0, sum(pool, (f) => p(f).cfSxy) / sxx) : 0;
    const sb = sum(pool, (f) => p(f).cfSb);
    const meanPosition = sb > 0 ? sum(pool, (f) => p(f).cfSx) / sb : 0;
    const common = { kind: "paper" as const, unit, rf: 1 + rejRate * retries, cf: 1 + alpha * meanPosition, paper: { rejRate, retries, alpha } };
    const size = (f: SampleFeature) => sizeOf(f, unit);
    if (unit === "fp") {
      const total = sum(pool, size);
      rows.push({ ...common, groupKey: "all", sampleSize: pool.length, gammaIn: sum(pool, (f) => p(f).baseIn) / total, gammaOut: sum(pool, (f) => f.baseTokensOut) / total });
      continue;
    }
    // FP のない機能は B（中くらい）として数える（ADR 0025 と同じ）
    const cls = (f: SampleFeature) => complexityClass(f.fp) ?? "B";
    const medium = pool.filter((f) => cls(f) === "B"); // paperMediumCount と同じ条件
    if (medium.length < PAPER_MIN_CELL) continue;
    const gammaIn = sum(medium, (f) => p(f).baseIn) / sum(medium, size);
    const gammaOut = sum(medium, (f) => f.baseTokensOut) / sum(medium, size);
    rows.push({ ...common, groupKey: "all", sampleSize: pool.length, gammaIn, gammaOut });
    const mean = (fs: SampleFeature[]) => sum(fs, (f) => p(f).baseIn + f.baseTokensOut) / fs.length;
    const base = mean(medium);
    for (const c of ["A", "B", "C"] as const) {
      const fs = pool.filter((f) => cls(f) === c);
      if (fs.length === 0) continue;
      const cw = mean(fs) / base;
      rows.push({ ...common, groupKey: `class:${c}`, sampleSize: fs.length, gammaIn: gammaIn * cw, gammaOut: gammaOut * cw });
    }
  }
  return rows;
}

/** 純粋な計算：確定した機能の実績から、グループごとの γ を出す */
export function computeGammas(sample: SampleFeature[]): GammaRow[] {
  const rows: GammaRow[] = computePaperGammas(sample);
  for (const unit of ["fp", "sp"] as const) {
    const size = (f: SampleFeature) => sizeOf(f, unit);
    for (const kind of ["simple", "acem"] as const) {
      const pool = gammaPool(sample, kind, unit);
      if (pool.length < MIN_SAMPLE) continue;
      const tin = (f: SampleFeature) => (kind === "acem" ? f.baseTokensIn : f.tokensIn);
      const tout = (f: SampleFeature) => (kind === "acem" ? f.baseTokensOut : f.tokensOut);
      const rfOf = (fs: SampleFeature[]) => (kind === "acem" ? median(fs.map((f) => (f.tokensIn + f.tokensOut) / (f.baseTokensIn + f.baseTokensOut))) : null);
      const allIn = median(pool.map((f) => tin(f) / size(f))) ?? 0;
      const allOut = median(pool.map((f) => tout(f) / size(f))) ?? 0;
      const allRf = rfOf(pool);
      rows.push({ kind, unit, groupKey: "all", sampleSize: pool.length, gammaIn: allIn, gammaOut: allOut, rf: allRf });
      // グループごと（モデル・分野）。件数が少ないほど全体の値に寄せる
      const groups = new Map<string, SampleFeature[]>();
      for (const f of pool) {
        if (f.mainModel !== null) groups.set(`model:${f.mainModel}`, [...(groups.get(`model:${f.mainModel}`) ?? []), f]);
        if (f.domain !== null) groups.set(`domain:${f.domain}`, [...(groups.get(`domain:${f.domain}`) ?? []), f]);
        // 複雑度区分（FP の固定の区切り。estimate/complexity.ts）
        const cls = complexityClass(f.fp);
        if (cls !== null) groups.set(`class:${cls}`, [...(groups.get(`class:${cls}`) ?? []), f]);
      }
      for (const [key, fs] of groups) {
        const n = fs.length;
        const shrink = (g: number, a: number) => (n * g + SHRINK_K * a) / (n + SHRINK_K);
        const gRf = rfOf(fs);
        rows.push({
          kind,
          unit,
          groupKey: key,
          sampleSize: n,
          gammaIn: shrink(median(fs.map((f) => tin(f) / size(f))) ?? allIn, allIn),
          gammaOut: shrink(median(fs.map((f) => tout(f) / size(f))) ?? allOut, allOut),
          rf: gRf === null || allRf === null ? null : shrink(gRf, allRf),
        });
      }
    }
  }
  return rows;
}

export interface FeatureRow {
  id: string;
  project_id: string;
  domain: string | null;
  fp_ei: number | null;
  fp_eo: number | null;
  fp_eq: number | null;
  fp_ilf: number | null;
  fp_eif: number | null;
  fp_complexity: string | null;
  story_points: number | null;
}

export function fpOf(f: FeatureRow): number {
  if (f.fp_complexity !== "low" && f.fp_complexity !== "average" && f.fp_complexity !== "high") return 0;
  return unadjustedFp({ ei: f.fp_ei ?? 0, eo: f.fp_eo ?? 0, eq: f.fp_eq ?? 0, ilf: f.fp_ilf ?? 0, eif: f.fp_eif ?? 0, complexity: f.fp_complexity });
}

/** プロジェクトで一番使っているモデル（金額。見積もりの金額への換算と、γ のグループ選びに使う） */
export async function projectMainModel(db: D1Database, projectId: string): Promise<string | null> {
  const r = await first<{ model_id: string }>(
    db,
    `SELECT u.model_id FROM session_usage u JOIN sessions s ON s.id = u.session_id WHERE s.project_id = ?
      GROUP BY u.model_id ORDER BY SUM(COALESCE(u.cost_microusd, 0)) DESC LIMIT 1`,
    projectId,
  );
  return r?.model_id ?? null;
}

/**
 * 入力トークンの内訳の割合（通常・キャッシュの読み込み・書き込み5分・1時間。足すと1）。
 * 見積もりのトークンは、実績と同じくキャッシュの読み込みを含む入力の合計なので、金額にするときは実績の割合で分ける
 */
export interface InputMix {
  plain: number;
  cacheRead: number;
  write5m: number;
  write1h: number;
}

/** 割合を信用する入力トークンの下限。これより少なければ、もっと広い範囲（全プロジェクト）の実績を使う */
const MIX_MIN_TOKENS = 1_000_000;

export function inputMixOf(t: InputMix): InputMix | null {
  const total = t.plain + t.cacheRead + t.write5m + t.write1h;
  if (total < MIX_MIN_TOKENS) return null;
  return { plain: t.plain / total, cacheRead: t.cacheRead / total, write5m: t.write5m / total, write1h: t.write1h / total };
}

/** プロジェクト × モデルごと（キー `プロジェクトID|モデル`）と、モデルごと（キー `|モデル`）の、入力トークンの内訳の合計 */
export async function inputTokenTotals(db: D1Database): Promise<Map<string, InputMix>> {
  const rows = await all<{ project_id: string | null; model_id: string; plain: number; cache_read: number; write5m: number; write1h: number }>(
    db,
    `SELECT s.project_id, u.model_id, SUM(u.tokens_in) AS plain, SUM(u.tokens_cache_read) AS cache_read,
            SUM(u.tokens_cache_write_5m) AS write5m, SUM(u.tokens_cache_write_1h) AS write1h
       FROM session_usage u JOIN sessions s ON s.id = u.session_id
      GROUP BY s.project_id, u.model_id`,
  );
  const totals = new Map<string, InputMix>();
  const add = (key: string, r: (typeof rows)[number]) => {
    const t = totals.get(key) ?? { plain: 0, cacheRead: 0, write5m: 0, write1h: 0 };
    totals.set(key, { plain: t.plain + r.plain, cacheRead: t.cacheRead + r.cache_read, write5m: t.write5m + r.write5m, write1h: t.write1h + r.write1h });
  };
  for (const r of rows) {
    if (r.project_id !== null) add(`${r.project_id}|${r.model_id}`, r);
    add(`|${r.model_id}`, r);
  }
  return totals;
}

/** そのプロジェクトでそのモデルを使った実績の割合。少なければ全プロジェクトの割合。どちらもなければ null（全部を通常の単価で換算） */
export function pickInputMix(totals: Map<string, InputMix>, projectId: string, modelId: string | null): InputMix | null {
  if (modelId === null) return null;
  const own = totals.get(`${projectId}|${modelId}`);
  const all_ = totals.get(`|${modelId}`);
  return (own === undefined ? null : inputMixOf(own)) ?? (all_ === undefined ? null : inputMixOf(all_));
}

/** 見積もりのトークンを金額にする。入力は、実績の割合（mix）でキャッシュの読み込みなどに分けて換算する。mix がなければ全部を通常の単価で */
export function costOf(tokensIn: number, tokensOut: number, modelId: string | null, at: string, mix: InputMix | null = null): number | null {
  if (modelId === null) return null;
  const m = mix ?? { plain: 1, cacheRead: 0, write5m: 0, write1h: 0 };
  return costMicroUsd(
    { inputTokens: tokensIn * m.plain, outputTokens: tokensOut, cacheReadTokens: tokensIn * m.cacheRead, cacheWrite5mTokens: tokensIn * m.write5m, cacheWrite1hTokens: tokensIn * m.write1h },
    modelId,
    new Date(at),
  );
}

/** 確定した機能の実績（now までに確定したもの） */
export async function loadGammaSample(db: D1Database, now: string): Promise<SampleFeature[]> {
  type PaperColumns = { paper_base_in: number | null; rej_outputs: number | null; rej_episodes: number | null; rej_retries: number | null; cf_sxy: number | null; cf_sxx: number | null; cf_sx: number | null; cf_sb: number | null; cf_segments: number | null };
  const sample = await all<FeatureRow & PaperColumns & { tokens_in: number; tokens_out: number; base_tokens_in: number; base_tokens_out: number; base_known: number; main_model: string | null }>(
    db,
    `SELECT f.id, f.project_id, f.domain, f.fp_ei, f.fp_eo, f.fp_eq, f.fp_ilf, f.fp_eif, f.fp_complexity, f.story_points,
            a.tokens_in, a.tokens_out, a.base_tokens_in, a.base_tokens_out, a.base_known, a.main_model,
            a.paper_base_in, a.rej_outputs, a.rej_episodes, a.rej_retries, a.cf_sxy, a.cf_sxx, a.cf_sx, a.cf_sb, a.cf_segments
       FROM wbs_features f JOIN feature_actuals a ON a.feature_id = f.id
      WHERE f.finalized_at IS NOT NULL AND f.finalized_at <= ? AND a.tokens_out > 0`,
    now,
  );
  return sample.map((f) => ({
      domain: f.domain,
      mainModel: f.main_model,
      fp: fpOf(f),
      sp: f.story_points,
      tokensIn: f.tokens_in,
      tokensOut: f.tokens_out,
      baseTokensIn: f.base_tokens_in,
      baseTokensOut: f.base_tokens_out,
      baseKnown: f.base_known === 1,
      paper:
        // cf_sb のない行は、CF の和の意味が前の版（比の平均）なので使わない（次の集計で書き直される）
        f.paper_base_in === null || f.cf_sb === null
          ? null
          : {
              baseIn: f.paper_base_in,
              rejOutputs: f.rej_outputs ?? 0,
              rejEpisodes: f.rej_episodes ?? 0,
              rejRetries: f.rej_retries ?? 0,
              cfSxy: f.cf_sxy ?? 0,
              cfSxx: f.cf_sxx ?? 0,
              cfSx: f.cf_sx ?? 0,
              cfSb: f.cf_sb,
              cfSegments: f.cf_segments ?? 0,
            },
  }));
}

/** 毎日1回：γ を求め直し、まだ着手していない機能を見積もる */
export async function refreshGammaAndEstimates(db: D1Database, now: string): Promise<{ versions: number; estimates: number }> {
  const gammas = computeGammas(await loadGammaSample(db, now));

  // 前の版と同じなら新しい版を作らない
  let versions = 0;
  const current = new Map<string, { id: string } & GammaRow>();
  for (const g of gammas) {
    const prev = await first<{ id: string; sample_size: number; gamma_in: number; gamma_out: number; rf: number | null; cf: number | null }>(
      db,
      `SELECT id, sample_size, gamma_in, gamma_out, rf, cf FROM gamma_versions WHERE kind = ? AND unit = ? AND group_key = ? AND method_version = ?
        ORDER BY computed_at DESC LIMIT 1`,
      g.kind,
      g.unit,
      g.groupKey,
      GAMMA_METHOD_VERSION,
    );
    const same = prev !== null && prev.sample_size === g.sampleSize && prev.gamma_in === g.gammaIn && prev.gamma_out === g.gammaOut && prev.rf === g.rf && prev.cf === (g.cf ?? null);
    const id = same ? prev.id : newId();
    if (!same) {
      await db
        .prepare(
          `INSERT INTO gamma_versions (id, kind, unit, group_key, sample_size, gamma_in, gamma_out, rf, cf, rej_rate, retries, alpha, cutoff_at, method_version, computed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(id, g.kind, g.unit, g.groupKey, g.sampleSize, g.gammaIn, g.gammaOut, g.rf, g.cf ?? null, g.paper?.rejRate ?? null, g.paper?.retries ?? null, g.paper?.alpha ?? null, now, GAMMA_METHOD_VERSION, now)
        .run();
      versions += 1;
    }
    current.set(`${g.kind}:${g.unit}:${g.groupKey}`, { id, ...g });
  }
  if (current.size === 0) return { versions, estimates: 0 };

  // まだ着手していない機能（作業もコミットの対応もない）
  const todo = await all<FeatureRow>(
    db,
    `SELECT f.id, f.project_id, f.domain, f.fp_ei, f.fp_eo, f.fp_eq, f.fp_ilf, f.fp_eif, f.fp_complexity, f.story_points
       FROM wbs_features f LEFT JOIN feature_actuals a ON a.feature_id = f.id
      WHERE f.removed_at IS NULL AND f.completed_at IS NULL AND COALESCE(a.sessions, 0) = 0
        AND NOT EXISTS (SELECT 1 FROM commit_feature_links c WHERE c.feature_id = f.id)`,
  );
  const mainModels = new Map<string, string | null>();
  const totals = todo.length === 0 ? new Map<string, InputMix>() : await inputTokenTotals(db);
  let estimates = 0;
  for (const f of todo) {
    if (!mainModels.has(f.project_id)) mainModels.set(f.project_id, await projectMainModel(db, f.project_id));
    const model = mainModels.get(f.project_id) ?? null;
    for (const [method, kind, unit] of [
      ["fp_simple", "simple", "fp"],
      ["fp_acem", "acem", "fp"],
      ["sp", "simple", "sp"],
      ["fp_acem_paper", "paper", "fp"],
      ["sp_acem_paper", "paper", "sp"],
    ] as const) {
      const size = unit === "fp" ? fpOf(f) : (f.story_points ?? 0);
      if (size <= 0) continue;
      // 論文どおりの ACEM はグループに分けない（SP だけ複雑度の重み CW を掛けた行を使う）
      const g =
        kind === "paper"
          ? ((unit === "sp" ? current.get(`paper:sp:class:${complexityClass(fpOf(f)) ?? "B"}`) : undefined) ?? current.get(`paper:${unit}:all`))
          : ((model === null ? undefined : current.get(`${kind}:${unit}:model:${model}`)) ??
            (f.domain === null ? undefined : current.get(`${kind}:${unit}:domain:${f.domain}`)) ??
            current.get(`${kind}:${unit}:all`));
      if (g === undefined) continue;
      const last = await first<{ gamma_version_id: string | null }>(
        db,
        "SELECT gamma_version_id FROM feature_estimates WHERE feature_id = ? AND method = ? ORDER BY estimated_at DESC LIMIT 1",
        f.id,
        method,
      );
      if (last?.gamma_version_id === g.id) continue;
      const rf = kind === "simple" ? null : (g.rf ?? 1);
      const cf = kind === "paper" ? (g.cf ?? 1) : null;
      // 式4：RF・CF は入力と出力の両方に掛ける
      const estIn = Math.round(size * g.gammaIn * (rf ?? 1) * (cf ?? 1));
      const estOut = Math.round(size * g.gammaOut * (rf ?? 1) * (cf ?? 1));
      await db
        .prepare(
          `INSERT OR REPLACE INTO feature_estimates (feature_id, method, gamma_version_id, est_tokens_in, est_tokens_out, est_cost_micro, pricing_model_id, rf, cf, before_start, estimated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
        )
        .bind(f.id, method, g.id, estIn, estOut, costOf(estIn, estOut, model, now, pickInputMix(totals, f.project_id, model)), model, rf, cf, now)
        .run();
      estimates += 1;
    }
  }
  return { versions, estimates };
}

export interface MethodScore {
  method: string;
  n: number;
  /** 平均の相対誤差 */
  mmre: number | null;
  /** 相対誤差の中央値 */
  mdmre: number | null;
  /** 相対誤差が25%以内に収まった割合 */
  pred25: number | null;
}

/** 純粋な計算：見積もりと実績の組から、MMRE・MdMRE・PRED(25) を出す */
export function scoreEstimates(pairs: { method: string; estimate: number; actual: number }[]): MethodScore[] {
  const by = new Map<string, number[]>();
  for (const p of pairs) {
    if (p.actual <= 0) continue;
    by.set(p.method, [...(by.get(p.method) ?? []), Math.abs(p.actual - p.estimate) / p.actual]);
  }
  return [...by.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([method, mres]) => ({
      method,
      n: mres.length,
      mmre: mres.reduce((a, x) => a + x, 0) / mres.length,
      mdmre: median(mres),
      pred25: mres.filter((x) => x <= 0.25).length / mres.length,
    }));
}

/**
 * 当たり外れの評価。確定した機能ごとに、着手前に出した見積もり（方法ごとに、着手より前で一番新しいもの）と、実績のトークン（入力＋出力）を比べる
 */
export async function evaluateEstimates(db: D1Database): Promise<MethodScore[]> {
  const rows = await all<{ method: string; est: number; actual: number }>(
    db,
    `SELECT e.method, COALESCE(e.est_tokens_in, 0) + COALESCE(e.est_tokens_out, 0) AS est, a.tokens_in + a.tokens_out AS actual
       FROM wbs_features f
       JOIN feature_actuals a ON a.feature_id = f.id
       JOIN feature_estimates e ON e.feature_id = f.id AND e.before_start = 1
      WHERE f.finalized_at IS NOT NULL AND f.started_at_estimate = 0
        AND e.estimated_at = (SELECT MAX(x.estimated_at) FROM feature_estimates x
                               WHERE x.feature_id = f.id AND x.method = e.method AND x.before_start = 1
                                 AND (a.first_activity_at IS NULL OR x.estimated_at <= a.first_activity_at))`,
  );
  return scoreEstimates(rows.map((r) => ({ method: r.method, estimate: r.est, actual: r.actual })));
}
