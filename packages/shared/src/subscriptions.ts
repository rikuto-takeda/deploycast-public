/**
 * 開発に使う AI のサブスクのプランと月額（ADR 0022）。
 *
 * - CLI が PC の設定ファイルから読んで送るのは SUBSCRIPTION_PLANS の名前だけ。一覧にない値は "other"
 * - 月額は「マイクロドル / 月」の整数で、effectiveFrom（UTC の日付）で版管理する。過去の月は、その月の値で計算し直せる
 * - 月額が決まらないプラン（Team・Enterprise、ChatGPT Pro の $100 と $200 など）は表に入れない。設定で選んでもらう
 * - 年払いの割引と消費税は入れない
 *
 * 出典：https://claude.com/pricing（2026-10-10確認）。ChatGPT は公式の料金ページ https://chatgpt.com/pricing を自動では読めなかったため、
 *       複数の解説記事で確認した（2026-10-10）。更新は公式の料金ページを見て、このファイルへの PR で行う。
 */

/** CLI が送るプランの名前。"none" は API キーで使っている（サブスクではない） */
export const SUBSCRIPTION_PLANS = [
  "none",
  "free",
  "claude_pro",
  "claude_max_5x",
  "claude_max_20x",
  "claude_team",
  "claude_enterprise",
  "chatgpt_go",
  "chatgpt_plus",
  "chatgpt_pro",
  "chatgpt_business",
  "chatgpt_enterprise",
  "chatgpt_edu",
  "other",
] as const;
export type SubscriptionPlan = (typeof SUBSCRIPTION_PLANS)[number];

/** 設定で選べるプラン。PC では見分けられない ChatGPT Pro の2つを足す */
export const SETTING_PLANS = [...SUBSCRIPTION_PLANS, "chatgpt_pro_100", "chatgpt_pro_200"] as const;
export type SettingPlan = (typeof SETTING_PLANS)[number];

export interface SubscriptionPrice {
  plan: SettingPlan;
  /** この日（UTC、YYYY-MM-DD）以降の月に使う */
  effectiveFrom: string;
  monthlyMicro: number;
}

const usd = (v: number) => Math.round(v * 1_000_000);

export const SUBSCRIPTION_PRICES: readonly SubscriptionPrice[] = [
  { plan: "free", effectiveFrom: "2020-01-01", monthlyMicro: 0 },
  { plan: "claude_pro", effectiveFrom: "2026-10-10", monthlyMicro: usd(20) },
  { plan: "claude_max_5x", effectiveFrom: "2026-10-10", monthlyMicro: usd(100) },
  { plan: "claude_max_20x", effectiveFrom: "2026-10-10", monthlyMicro: usd(200) },
  { plan: "chatgpt_go", effectiveFrom: "2026-10-10", monthlyMicro: usd(8) },
  { plan: "chatgpt_plus", effectiveFrom: "2026-10-10", monthlyMicro: usd(20) },
  { plan: "chatgpt_pro_100", effectiveFrom: "2026-10-10", monthlyMicro: usd(100) },
  { plan: "chatgpt_pro_200", effectiveFrom: "2026-10-10", monthlyMicro: usd(200) },
];

/**
 * その月（YYYY-MM）のプランの月額。決まらないプラン・"none" は null。
 * 表の一番古い値より前の月は、一番古い値を使う（DeployCast を使い始める前に表を作っていなかっただけなので）
 */
export function subscriptionPrice(plan: SettingPlan, month: string): number | null {
  const rows = SUBSCRIPTION_PRICES.filter((p) => p.plan === plan).sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
  if (rows.length === 0) return null;
  const monthEnd = `${month}-31`;
  const applicable = rows.filter((p) => p.effectiveFrom <= monthEnd);
  return (applicable[applicable.length - 1] ?? rows[0])?.monthlyMicro ?? null;
}

/** 画面に出すプランの名前 */
export const SUBSCRIPTION_LABEL: Record<SettingPlan, string> = {
  none: "サブスクではない（API で支払い）",
  free: "無料のプラン",
  claude_pro: "Claude Pro",
  claude_max_5x: "Claude Max 5x",
  claude_max_20x: "Claude Max 20x",
  claude_team: "Claude Team",
  claude_enterprise: "Claude Enterprise",
  chatgpt_go: "ChatGPT Go",
  chatgpt_plus: "ChatGPT Plus",
  chatgpt_pro: "ChatGPT Pro",
  chatgpt_pro_100: "ChatGPT Pro（$100）",
  chatgpt_pro_200: "ChatGPT Pro（$200）",
  chatgpt_business: "ChatGPT Business",
  chatgpt_enterprise: "ChatGPT Enterprise",
  chatgpt_edu: "ChatGPT Edu",
  other: "その他のプラン",
};

/** ツールごとに、設定で選べるプランの並び（ChatGPT Pro は見分けのつく2つだけ） */
export const PLAN_CHOICES: Record<"claude-code" | "codex", SettingPlan[]> = {
  "claude-code": ["claude_pro", "claude_max_5x", "claude_max_20x"],
  codex: ["chatgpt_go", "chatgpt_plus", "chatgpt_pro_100", "chatgpt_pro_200"],
};
