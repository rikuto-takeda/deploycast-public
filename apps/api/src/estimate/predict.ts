/**
 * 予測モデル（要件定義書 §11 フェーズ6）。確定した機能から、機能を作るのにかかるトークン数を予測する。
 * - 形：log(入力＋出力のトークン) ＝ 定数 ＋ a·log(FP) ＋ b·log(SP) ＋ 分野ごとの値 ＋ モデルごとの値（リッジ回帰）
 * - 説明変数は着手前にわかるもの（FP・SP・分野）と、使ったモデルだけ。行数などの終わってからわかる値は使わない
 * - 確定した機能が PREDICT_MIN_SAMPLE 件たまるまでは学習しない（数千件をめざして集める）
 * - 確定した順に並べ、新しい 20% を取っておいて当たり具合（MMRE・MdMRE・PRED(25)）を測る。版を付けて残し、前の版は消さない
 */
import { all, run } from "../db.ts";
import { newId } from "../lib/crypto.ts";
import { type FeatureRow, fpOf, median } from "./gamma.ts";

export const PREDICT_MIN_SAMPLE = 200;
export const PREDICT_METHOD_VERSION = "loglinear-2026-10-08.1";
const RIDGE_LAMBDA = 1;
/** 分野・モデルは、件数がこれ未満なら「その他」にまとめる */
const MIN_LEVEL = 5;

export interface PredictSample {
  fp: number;
  sp: number | null;
  domain: string | null;
  model: string | null;
  tokens: number;
  finalizedAt: string;
}

export interface LinearModel {
  features: string[];
  coefficients: number[];
}

/** 説明変数の名前の一覧（分野・モデルは件数の多いものだけ） */
export function featureNames(train: PredictSample[]): string[] {
  const levels = (key: "domain" | "model") => {
    const counts = new Map<string, number>();
    for (const s of train) {
      const v = s[key];
      if (v !== null) counts.set(v, (counts.get(v) ?? 0) + 1);
    }
    return [...counts.entries()].filter(([, n]) => n >= MIN_LEVEL).map(([v]) => `${key}:${v}`).sort();
  };
  return ["intercept", "log_fp", "log_sp", ...levels("domain"), ...levels("model")];
}

export function row(s: PredictSample, names: string[]): number[] {
  return names.map((n) => {
    if (n === "intercept") return 1;
    if (n === "log_fp") return Math.log(Math.max(1, s.fp));
    if (n === "log_sp") return Math.log(1 + Math.max(0, s.sp ?? 0));
    if (n.startsWith("domain:")) return s.domain === n.slice(7) ? 1 : 0;
    if (n.startsWith("model:")) return s.model === n.slice(6) ? 1 : 0;
    return 0;
  });
}

/** リッジ回帰（定数項には罰則をかけない）。正規方程式をガウスの消去法で解く */
export function fitRidge(X: number[][], y: number[], lambda = RIDGE_LAMBDA): number[] {
  const k = X[0]?.length ?? 0;
  const A = Array.from({ length: k }, () => new Array<number>(k + 1).fill(0));
  for (let i = 0; i < X.length; i++) {
    const xi = X[i] as number[];
    for (let a = 0; a < k; a++) {
      for (let b = 0; b < k; b++) (A[a] as number[])[b] = ((A[a] as number[])[b] as number) + (xi[a] as number) * (xi[b] as number);
      (A[a] as number[])[k] = ((A[a] as number[])[k] as number) + (xi[a] as number) * (y[i] as number);
    }
  }
  for (let a = 1; a < k; a++) (A[a] as number[])[a] = ((A[a] as number[])[a] as number) + lambda;
  for (let col = 0; col < k; col++) {
    let pivot = col;
    for (let r = col + 1; r < k; r++) if (Math.abs((A[r] as number[])[col] as number) > Math.abs((A[pivot] as number[])[col] as number)) pivot = r;
    [A[col], A[pivot]] = [A[pivot] as number[], A[col] as number[]];
    const p = (A[col] as number[])[col] as number;
    if (Math.abs(p) < 1e-12) continue;
    for (let r = 0; r < k; r++) {
      if (r === col) continue;
      const f = ((A[r] as number[])[col] as number) / p;
      for (let c = col; c <= k; c++) (A[r] as number[])[c] = ((A[r] as number[])[c] as number) - f * ((A[col] as number[])[c] as number);
    }
  }
  return A.map((r, i) => {
    const d = r[i] as number;
    return Math.abs(d) < 1e-12 ? 0 : (r[k] as number) / d;
  });
}

export function predictTokens(m: LinearModel, s: PredictSample): number {
  const x = row(s, m.features);
  return Math.exp(x.reduce((a, v, i) => a + v * (m.coefficients[i] ?? 0), 0));
}

/** 学習して、取っておいた機能で当たり具合を測る。件数が足りなければ null */
export function trainAndEvaluate(samples: PredictSample[]): { model: LinearModel; trainSize: number; testSize: number; mmre: number; mdmre: number; pred25: number } | null {
  const usable = samples.filter((s) => s.fp > 0 && s.tokens > 0).sort((a, b) => a.finalizedAt.localeCompare(b.finalizedAt));
  if (usable.length < PREDICT_MIN_SAMPLE) return null;
  const cut = Math.floor(usable.length * 0.8);
  const train = usable.slice(0, cut);
  const test = usable.slice(cut);
  const names = featureNames(train);
  const model = { features: names, coefficients: fitRidge(train.map((s) => row(s, names)), train.map((s) => Math.log(s.tokens))) };
  const mres = test.map((s) => Math.abs(predictTokens(model, s) - s.tokens) / s.tokens);
  return {
    model,
    trainSize: train.length,
    testSize: test.length,
    mmre: mres.reduce((a, b) => a + b, 0) / mres.length,
    mdmre: median(mres) ?? 0,
    pred25: mres.filter((e) => e <= 0.25).length / mres.length,
  };
}

/** 毎日の γ の計算のあとに呼ぶ。件数が足りなければ何もしない */
export async function refreshPredictionModel(db: D1Database, now: string): Promise<boolean> {
  const rows = await all<FeatureRow & { finalized_at: string; tokens: number; main_model: string | null }>(
    db,
    `SELECT f.id, f.project_id, f.domain, f.fp_ei, f.fp_eo, f.fp_eq, f.fp_ilf, f.fp_eif, f.fp_complexity, f.story_points, f.finalized_at,
            a.tokens_in + a.tokens_out AS tokens, a.main_model
       FROM wbs_features f JOIN feature_actuals a ON a.feature_id = f.id
      WHERE f.finalized_at IS NOT NULL AND f.finalized_at <= ? AND a.tokens_out > 0`,
    now,
  );
  const r = trainAndEvaluate(rows.map((f) => ({ fp: fpOf(f), sp: f.story_points, domain: f.domain, model: f.main_model, tokens: f.tokens, finalizedAt: f.finalized_at })));
  if (r === null) return false;
  await run(
    db,
    `INSERT INTO prediction_models (id, kind, target, features, coefficients, train_size, test_size, mmre, mdmre, pred25, cutoff_at, method_version, trained_at)
     VALUES (?, 'loglinear', 'tokens_total', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    newId(),
    JSON.stringify(r.model.features),
    JSON.stringify(r.model.coefficients),
    r.trainSize,
    r.testSize,
    r.mmre,
    r.mdmre,
    r.pred25,
    now,
    PREDICT_METHOD_VERSION,
    now,
  );
  return true;
}
