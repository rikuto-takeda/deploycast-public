/**
 * サブスクで節約できた金額（ADR 0022。登録は ADR 0026）。ユーザーごと・ツールごとに、セッションがあった月（UTC の暦の月）ごとに
 * 「API 換算額 − その月のプランの月額（1か月分）」を足す。
 *
 * - 設定でサブスクを登録したサービス（Claude・ChatGPT。複数可）は、その月に契約していたものの月額をすべて足す
 * - 登録がないサービスは、その月の最後に読めたプラン、なければ前の月までで最後に読めたプラン
 * - "none"（API で払っている）の月と、プランが分からない月は数えない
 * - 月額が決まらないプラン（Team・Enterprise、ChatGPT Pro など）の月は数えず、設定を案内する
 */
import { type SettingPlan, SETTING_PLANS, subscriptionPrice } from "@deploycast/shared";
import { all } from "../db.ts";
import { currentFx } from "./fx.ts";

export type SubscriptionTool = "claude-code" | "codex";
export const SUBSCRIPTION_TOOLS: readonly SubscriptionTool[] = ["claude-code", "codex"];

/** サブスクのサービス。Claude は Claude Code、ChatGPT は Codex の利用と比べる */
export type SubscriptionService = "claude" | "chatgpt";
export const SUBSCRIPTION_SERVICES: readonly SubscriptionService[] = ["claude", "chatgpt"];
export const SERVICE_TOOL: Record<SubscriptionService, SubscriptionTool> = { claude: "claude-code", chatgpt: "codex" };

/**
 * 設定で登録したサブスク（複数可）。登録があるサービスは、自動で読んだプランの代わりに、その月に契約していたものをすべて足す。
 * startMonth・endMonth（YYYY-MM）が null なら、その端は区切らない
 */
export interface Registration {
  id: number;
  service: SubscriptionService;
  plan: SettingPlan | "custom";
  /** custom のときの月額（マイクロドル。円は今のレートで換算） */
  monthlyMicroUsd: number | null;
  startMonth: string | null;
  endMonth: string | null;
}

export interface MonthUsage {
  tool: SubscriptionTool;
  /** YYYY-MM */
  month: string;
  /** その月のセッションの API 換算額の合計（金額を出せなかったセッションは入らない） */
  apiMicro: number;
  /** その月の最後に読めたプラン。なければ null */
  detected: SettingPlan | null;
}

export type Savings =
  /** サブスクの月がない（API で払っている・まだ記録がない） */
  | { kind: "none" }
  /** サブスクを使っているが、月額が決まらないので出せない */
  | { kind: "needs_price"; tools: SubscriptionTool[] }
  | {
      kind: "ok";
      /** 節約できた金額（マイナスなら API で払うより高くついている） */
      savedMicro: number;
      apiMicro: number;
      feeMicro: number;
      /** 比べた月の数（ツールごとに数える） */
      months: number;
      /** 最初に比べた月（YYYY-MM） */
      since: string;
      /** 比べたプラン（最後の月のもの。ツールごと） */
      plans: { tool: SubscriptionTool; plan: SettingPlan | "custom" }[];
      /** 月額が決まらず比べられなかったツール */
      unpriced: SubscriptionTool[];
    };

const active = (r: Registration, month: string) => (r.startMonth === null || r.startMonth <= month) && (r.endMonth === null || month <= r.endMonth);

export function computeSavings(usage: MonthUsage[], registrations: readonly Registration[] = []): Savings {
  let apiMicro = 0;
  let feeMicro = 0;
  let months = 0;
  let since: string | null = null;
  const plans: { tool: SubscriptionTool; plan: SettingPlan | "custom" }[] = [];
  const unpriced: SubscriptionTool[] = [];

  for (const tool of SUBSCRIPTION_TOOLS) {
    const regs = registrations.filter((r) => SERVICE_TOOL[r.service] === tool);
    const rows = usage.filter((u) => u.tool === tool).sort((a, b) => a.month.localeCompare(b.month));
    let carried: SettingPlan | null = null;
    let lastPlans: (SettingPlan | "custom")[] = [];
    let needsPrice = false;
    for (const r of rows) {
      if (r.detected !== null) carried = r.detected;
      let fee: number | null;
      let monthPlans: (SettingPlan | "custom")[];
      if (regs.length > 0) {
        // 登録があるサービス：その月に契約していたものの月額を足す。どれも契約していない月は数えない
        const on = regs.filter((g) => active(g, r.month));
        if (on.length === 0) continue;
        const fees = on.map((g) => (g.plan === "custom" ? g.monthlyMicroUsd : subscriptionPrice(g.plan, r.month)));
        fee = fees.some((x) => x === null) ? null : fees.reduce<number>((a, x) => a + (x ?? 0), 0);
        monthPlans = on.map((g) => g.plan);
      } else {
        // 登録がないサービス：PC から自動で読んだプラン
        if (carried === null || carried === "none") continue;
        fee = subscriptionPrice(carried, r.month);
        monthPlans = [carried];
      }
      if (fee === null) {
        needsPrice = true;
        continue;
      }
      apiMicro += r.apiMicro;
      feeMicro += fee;
      months += 1;
      if (since === null || r.month < since) since = r.month;
      lastPlans = monthPlans;
    }
    for (const plan of lastPlans) plans.push({ tool, plan });
    if (needsPrice) unpriced.push(tool);
  }

  if (months === 0 || since === null) return unpriced.length > 0 ? { kind: "needs_price", tools: unpriced } : { kind: "none" };
  return { kind: "ok", savedMicro: apiMicro - feeMicro, apiMicro, feeMicro, months, since, plans, unpriced };
}

const isSettingPlan = (v: string): v is SettingPlan => (SETTING_PLANS as readonly string[]).includes(v);

export interface RegistrationRow {
  id: number;
  service: string;
  plan: string;
  monthly_amount: number | null;
  currency: string | null;
  start_month: string | null;
  end_month: string | null;
}

/** 登録したサブスク（削除したものを除く）。古い順 */
export async function listRegistrations(db: D1Database, userId: string): Promise<RegistrationRow[]> {
  return all<RegistrationRow>(
    db,
    "SELECT id, service, plan, monthly_amount, currency, start_month, end_month FROM user_subscriptions WHERE user_id = ? AND removed_at IS NULL ORDER BY id",
    userId,
  );
}

/** 登録の行を計算に使う形にする。円の月額は今のレートでドルにする */
export function toRegistration(row: RegistrationRow, jpyPerUsd: number): Registration | null {
  if (row.service !== "claude" && row.service !== "chatgpt") return null;
  if (row.plan === "custom") {
    if (row.monthly_amount === null || row.monthly_amount < 0) return null;
    const usd = row.currency === "JPY" ? Math.round(row.monthly_amount / jpyPerUsd) : row.monthly_amount;
    return { id: row.id, service: row.service, plan: "custom", monthlyMicroUsd: usd, startMonth: row.start_month, endMonth: row.end_month };
  }
  if (!isSettingPlan(row.plan)) return null;
  return { id: row.id, service: row.service, plan: row.plan, monthlyMicroUsd: null, startMonth: row.start_month, endMonth: row.end_month };
}

/** ツールごとに、最後に自動で読めたプラン（設定画面で「自動」の中身として見せる） */
export async function latestDetectedPlans(db: D1Database, userId: string): Promise<Partial<Record<SubscriptionTool, SettingPlan>>> {
  const rows = await all<{ tool_name: string; subscription: string }>(
    db,
    `SELECT tool_name, subscription FROM (
       SELECT tool_name, subscription, ROW_NUMBER() OVER (PARTITION BY tool_name ORDER BY started_at DESC) AS rn
         FROM sessions WHERE user_id = ? AND subscription IS NOT NULL)
      WHERE rn = 1`,
    userId,
  );
  const out: Partial<Record<SubscriptionTool, SettingPlan>> = {};
  for (const r of rows) if ((r.tool_name === "claude-code" || r.tool_name === "codex") && isSettingPlan(r.subscription)) out[r.tool_name] = r.subscription;
  return out;
}

export async function loadSavings(env: Env, userId: string): Promise<Savings> {
  const [costs, detected, rows, fx] = await Promise.all([
    all<{ tool_name: string; month: string; api_micro: number | null }>(
      env.DB,
      `SELECT tool_name, substr(started_at, 1, 7) AS month, SUM(cost_microusd_equiv) AS api_micro
         FROM sessions WHERE user_id = ? GROUP BY tool_name, month`,
      userId,
    ),
    all<{ tool_name: string; month: string; subscription: string }>(
      env.DB,
      `SELECT tool_name, month, subscription FROM (
         SELECT tool_name, substr(started_at, 1, 7) AS month, subscription,
                ROW_NUMBER() OVER (PARTITION BY tool_name, substr(started_at, 1, 7) ORDER BY started_at DESC) AS rn
           FROM sessions WHERE user_id = ? AND subscription IS NOT NULL)
        WHERE rn = 1`,
      userId,
    ),
    listRegistrations(env.DB, userId),
    currentFx(env),
  ]);
  const plan = new Map(detected.map((d) => [`${d.tool_name}:${d.month}`, d.subscription]));
  const usage: MonthUsage[] = costs.flatMap((c) => {
    if (c.tool_name !== "claude-code" && c.tool_name !== "codex") return [];
    const p = plan.get(`${c.tool_name}:${c.month}`);
    return [{ tool: c.tool_name, month: c.month, apiMicro: c.api_micro ?? 0, detected: p !== undefined && isSettingPlan(p) ? p : null }];
  });
  return computeSavings(usage, rows.flatMap((r) => toRegistration(r, fx.jpyPerUsd) ?? []));
}
