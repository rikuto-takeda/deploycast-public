/**
 * アクティブ時間（要件定義書 §4.2.1）。
 * - AI が動いている時間（プロンプト送信〜Stop）はすべてアクティブ
 * - Stop から次のプロンプトまでは、閾値以内ならアクティブ（人が結果を確認している時間）、超えたらアイドル
 * ターンの時刻を保存しているので、閾値を変えても過去分を再計算できる。
 */

export const DEFAULT_IDLE_THRESHOLD_SECONDS = 300;

export interface Turn {
  startedAt: string;
  endedAt: string | null;
}

export function activeSeconds(turns: readonly Turn[], idleThresholdSeconds = DEFAULT_IDLE_THRESHOLD_SECONDS): number {
  const sorted = turns
    .map((t) => ({ start: Date.parse(t.startedAt), end: t.endedAt === null ? null : Date.parse(t.endedAt) }))
    .filter((t) => Number.isFinite(t.start))
    .sort((a, b) => a.start - b.start);

  let totalMs = 0;
  let previousEnd: number | null = null;
  for (const t of sorted) {
    if (previousEnd !== null && t.start > previousEnd) {
      const gap = t.start - previousEnd;
      if (gap <= idleThresholdSeconds * 1000) totalMs += gap;
    }
    // 終わっていないターン（中断・送信時点で実行中）は長さが分からないので数えない
    if (t.end !== null && Number.isFinite(t.end) && t.end > t.start) {
      totalMs += t.end - Math.max(t.start, previousEnd ?? t.start);
      previousEnd = Math.max(previousEnd ?? t.end, t.end);
    }
  }
  return Math.round(totalMs / 1000);
}
