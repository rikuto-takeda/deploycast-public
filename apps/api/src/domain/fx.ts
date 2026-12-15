/**
 * 円表示の換算レート（1ドルあたりの円）。1日1回、Cron で自動取得して KV に置く。
 * - 取得元：Frankfurter（欧州中央銀行の参考レート、登録不要）。取れなければ open.er-api.com
 * - 取得に失敗したら、前回の値をそのまま使う。一度も取れていなければ仮の値（150円）を使い、画面にその旨を出す
 * - 金額はマイクロドルで保存しているので、レートは表示のときに掛けるだけ（過去のデータは変わらない）
 */

const KV_KEY = "fx:usd-jpy";
export const FALLBACK_JPY_PER_USD = 150;

export interface FxRate {
  jpyPerUsd: number;
  /** レートの基準日（取得元が示す日付） */
  rateDate: string | null;
  fetchedAt: string | null;
  source: "frankfurter" | "er-api" | "fallback";
}

function plausible(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v > 50 && v < 500;
}

async function fromFrankfurter(): Promise<FxRate | null> {
  const res = await fetch("https://api.frankfurter.dev/v1/latest?base=USD&symbols=JPY", { signal: AbortSignal.timeout(5000) });
  if (!res.ok) return null;
  const body = (await res.json()) as { date?: unknown; rates?: { JPY?: unknown } };
  if (!plausible(body.rates?.JPY)) return null;
  return { jpyPerUsd: body.rates.JPY, rateDate: typeof body.date === "string" ? body.date : null, fetchedAt: new Date().toISOString(), source: "frankfurter" };
}

async function fromErApi(): Promise<FxRate | null> {
  const res = await fetch("https://open.er-api.com/v6/latest/USD", { signal: AbortSignal.timeout(5000) });
  if (!res.ok) return null;
  const body = (await res.json()) as { result?: unknown; time_last_update_unix?: unknown; rates?: { JPY?: unknown } };
  if (body.result !== "success" || !plausible(body.rates?.JPY)) return null;
  const date = typeof body.time_last_update_unix === "number" ? new Date(body.time_last_update_unix * 1000).toISOString().slice(0, 10) : null;
  return { jpyPerUsd: Math.round(body.rates.JPY * 100) / 100, rateDate: date, fetchedAt: new Date().toISOString(), source: "er-api" };
}

/** 取得元から最新のレートを取り、KV に保存する（Cron から1日1回）。取れなければ何もしない */
export async function refreshFx(env: Env): Promise<FxRate | null> {
  for (const source of [fromFrankfurter, fromErApi]) {
    try {
      const rate = await source();
      if (rate !== null) {
        await env.CACHE.put(KV_KEY, JSON.stringify(rate));
        return rate;
      }
    } catch (err) {
      console.error("fx fetch failed", err instanceof Error ? err.message : err);
    }
  }
  return null;
}

/** 今使っているレート。まだ一度も保存されていなければ、その場で1回だけ取りに行く */
export async function currentFx(env: Env): Promise<FxRate> {
  const cached = await env.CACHE.get<FxRate>(KV_KEY, "json");
  if (cached !== null && plausible(cached.jpyPerUsd)) return cached;
  return (await refreshFx(env)) ?? { jpyPerUsd: FALLBACK_JPY_PER_USD, rateDate: null, fetchedAt: null, source: "fallback" };
}
