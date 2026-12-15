/**
 * DeployCast が負担する AI の利用料の上限（ADR 0011 §5）。リポジトリごと・月ごと（UTC の暦月）と、全体の月ごとで止める。
 * 上限は環境変数で決める（ドル。空・0 以下なら上限なし）。超えたら AI は呼ばず、エラーにもしない（次の月にまた動く）。
 */
import { all, first } from "../db.ts";

export function capMicro(v: string | undefined): number | null {
  const n = Number(v ?? "");
  return Number.isFinite(n) && n > 0 ? Math.round(n * 1_000_000) : null;
}

/** その月の初め（UTC）。"2026-10-08T…" → "2026-10-01T00:00:00.000Z" */
export function monthStartOf(now: string): string {
  return `${now.slice(0, 7)}-01T00:00:00.000Z`;
}

/**
 * AI の種類ごとに枠を分ける（2026-10-13）。openai：要件定義書の読み込み（高い）／ jev：対応づけ・分類（安い）。
 * 枠を分けるのは、OpenAI が枠を使い切っても、安い Jev（コミットの対応づけ・プロンプトの分類）を止めないため
 */
export type AiProvider = "openai" | "jev";
/** llm_usage の model_id から AI の種類を決める（Jev は jev-…） */
const PROVIDER_SQL: Record<AiProvider, string> = { openai: "model_id NOT LIKE 'jev-%'", jev: "model_id LIKE 'jev-%'" };

export function aiCaps(env: Env, provider: AiProvider): { perRepo: number | null; total: number | null } {
  return provider === "jev"
    ? { perRepo: capMicro(env.JEV_MONTHLY_CAP_USD_PER_REPO), total: capMicro(env.JEV_MONTHLY_CAP_USD_TOTAL) }
    : { perRepo: capMicro(env.AI_MONTHLY_CAP_USD_PER_REPO), total: capMicro(env.AI_MONTHLY_CAP_USD_TOTAL) };
}

export async function withinAiBudget(env: Env, projectId: string, now: string, provider: AiProvider): Promise<boolean> {
  const monthStart = monthStartOf(now);
  const caps = aiCaps(env, provider);
  if (caps.perRepo !== null) {
    const used = await first<{ c: number | null }>(
      env.DB,
      `SELECT SUM(cost_micro) AS c FROM llm_usage WHERE project_id = ? AND created_at >= ? AND ${PROVIDER_SQL[provider]}`,
      projectId,
      monthStart,
    );
    if ((used?.c ?? 0) >= caps.perRepo) return false;
  }
  if (caps.total !== null) {
    const used = await first<{ c: number | null }>(env.DB, `SELECT SUM(cost_micro) AS c FROM llm_usage WHERE created_at >= ? AND ${PROVIDER_SQL[provider]}`, monthStart);
    if ((used?.c ?? 0) >= caps.total) return false;
  }
  return true;
}

export interface AiSpendReport {
  month: string;
  capTotalMicro: number | null;
  capPerRepoMicro: number | null;
  totalMicro: number;
  calls: number;
  byPurpose: { purpose: string; modelId: string; calls: number; inputTokens: number; cacheReadTokens: number; outputTokens: number; costMicro: number }[];
  byRepo: { fullName: string; calls: number; costMicro: number }[];
  /** 直近 6 か月（今月を含む。新しい順） */
  months: { month: string; calls: number; costMicro: number }[];
  /** AI の種類ごとの今月の利用と上限（枠は種類ごとに分かれている） */
  providers: { provider: AiProvider; calls: number; totalMicro: number; capTotalMicro: number | null; capPerRepoMicro: number | null; maxRepoMicro: number }[];
}

/** 運営者の画面用：今月と直近の月の、DeployCast が払った AI の利用料 */
export async function aiSpendReport(env: Env, now: string): Promise<AiSpendReport> {
  const monthStart = monthStartOf(now);
  const d = new Date(monthStart);
  d.setUTCMonth(d.getUTCMonth() - 5);
  const sixMonthsAgo = d.toISOString();
  const [total, byPurpose, byRepo, months, providerRows] = await Promise.all([
    first<{ c: number | null; n: number }>(env.DB, "SELECT SUM(cost_micro) AS c, COUNT(*) AS n FROM llm_usage WHERE created_at >= ?", monthStart),
    all<{ purpose: string; model_id: string; calls: number; input_tokens: number; cache_read_tokens: number; output_tokens: number; cost_micro: number }>(
      env.DB,
      `SELECT purpose, model_id, COUNT(*) AS calls, SUM(input_tokens) AS input_tokens, SUM(cache_read_tokens) AS cache_read_tokens,
              SUM(output_tokens) AS output_tokens, SUM(cost_micro) AS cost_micro
         FROM llm_usage WHERE created_at >= ? GROUP BY purpose, model_id ORDER BY cost_micro DESC`,
      monthStart,
    ),
    all<{ full_name: string | null; calls: number; cost_micro: number }>(
      env.DB,
      `SELECT p.full_name, COUNT(*) AS calls, SUM(u.cost_micro) AS cost_micro
         FROM llm_usage u LEFT JOIN projects p ON p.id = u.project_id
        WHERE u.created_at >= ? GROUP BY u.project_id ORDER BY cost_micro DESC`,
      monthStart,
    ),
    all<{ month: string; calls: number; cost_micro: number }>(
      env.DB,
      "SELECT substr(created_at, 1, 7) AS month, COUNT(*) AS calls, SUM(cost_micro) AS cost_micro FROM llm_usage WHERE created_at >= ? GROUP BY month ORDER BY month DESC",
      sixMonthsAgo,
    ),
    all<{ provider: string; calls: number; cost_micro: number; max_repo: number | null }>(
      env.DB,
      `SELECT provider, SUM(calls) AS calls, SUM(cost_micro) AS cost_micro, MAX(cost_micro) AS max_repo FROM (
         SELECT CASE WHEN model_id LIKE 'jev-%' THEN 'jev' ELSE 'openai' END AS provider, project_id, COUNT(*) AS calls, SUM(cost_micro) AS cost_micro
           FROM llm_usage WHERE created_at >= ? GROUP BY provider, project_id)
        GROUP BY provider`,
      monthStart,
    ),
  ]);
  const providers = (["openai", "jev"] as const).map((provider) => {
    const r = providerRows.find((x) => x.provider === provider);
    const caps = aiCaps(env, provider);
    return { provider, calls: r?.calls ?? 0, totalMicro: r?.cost_micro ?? 0, capTotalMicro: caps.total, capPerRepoMicro: caps.perRepo, maxRepoMicro: r?.max_repo ?? 0 };
  });
  return {
    month: now.slice(0, 7),
    capTotalMicro: capMicro(env.AI_MONTHLY_CAP_USD_TOTAL),
    capPerRepoMicro: capMicro(env.AI_MONTHLY_CAP_USD_PER_REPO),
    totalMicro: total?.c ?? 0,
    calls: total?.n ?? 0,
    byPurpose: byPurpose.map((r) => ({
      purpose: r.purpose,
      modelId: r.model_id,
      calls: r.calls,
      inputTokens: r.input_tokens,
      cacheReadTokens: r.cache_read_tokens,
      outputTokens: r.output_tokens,
      costMicro: r.cost_micro,
    })),
    byRepo: byRepo.map((r) => ({ fullName: r.full_name ?? "（リポジトリなし）", calls: r.calls, costMicro: r.cost_micro })),
    months: months.map((r) => ({ month: r.month, calls: r.calls, costMicro: r.cost_micro })),
    providers,
  };
}
