/**
 * 機能の複雑度区分 A／B／C（研究用。ADR 0010 §5）。FP（未調整）の固定の区切りで決める。
 * 要件定義書から作った WBS の段階で決まる値なので、着手前の予測にも使える。
 * 区切りは実績を見る前に決めて記録した（2026-10-08）。変えるときは版を上げ、前の版の結果と混ぜない
 */
export const COMPLEXITY_RULES_VERSION = "fp-fixed-2026-10-08.1";

/** A：FP 20未満、B：20以上40未満、C：40以上 */
export const COMPLEXITY_THRESHOLDS = { B: 20, C: 40 } as const;

export type ComplexityClass = "A" | "B" | "C";

export function complexityClass(fp: number | null): ComplexityClass | null {
  if (fp === null || !Number.isFinite(fp) || fp <= 0) return null;
  if (fp >= COMPLEXITY_THRESHOLDS.C) return "C";
  if (fp >= COMPLEXITY_THRESHOLDS.B) return "B";
  return "A";
}
