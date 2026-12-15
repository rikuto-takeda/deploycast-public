/**
 * 開発に使っている AI のサブスクのプランを、PC の設定ファイルから読む（ADR 0022）。
 *
 * - Claude Code：~/.claude.json の oauthAccount（organizationType と、Max の 5x・20x は userRateLimitTier）
 * - Codex：~/.codex/auth.json の auth_mode と、id_token（JWT）の中身の chatgpt_plan_type
 * - 返すのは SUBSCRIPTION_PLANS の名前だけ。鍵・トークン・メールアドレス・組織名は読んでも返さない。JWT は署名を確かめずに中身を読むだけ
 * - どちらも公式に決まった形式ではない。読めなければ null（送らない）
 * - ~/.claude.json は大きくなることがあるので、ファイルの更新時刻と大きさが同じなら前に読んだ結果を使う
 */
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { SubscriptionPlan } from "@deploycast/shared";
import { writeFileAtomic } from "./fs-util.ts";
import type { Paths } from "./paths.ts";

type Tool = "claude-code" | "codex";

/** Claude Code の oauthAccount から */
export function claudePlan(config: unknown): SubscriptionPlan | null {
  if (typeof config !== "object" || config === null) return null;
  const account = (config as { oauthAccount?: unknown }).oauthAccount;
  // ログインしていない（API キーで使っている）
  if (account === undefined || account === null) return "none";
  if (typeof account !== "object") return null;
  const a = account as Record<string, unknown>;
  const type = typeof a["organizationType"] === "string" ? a["organizationType"] : null;
  const tier = [a["userRateLimitTier"], a["organizationRateLimitTier"]].filter((v): v is string => typeof v === "string").join(" ");
  switch (type) {
    case "claude_pro":
      return "claude_pro";
    case "claude_max":
      return /max_20x/.test(tier) ? "claude_max_20x" : /max_5x/.test(tier) ? "claude_max_5x" : "other";
    case "claude_team":
      return "claude_team";
    case "claude_enterprise":
      return "claude_enterprise";
    case "claude_free":
      return "free";
    case null:
      return null;
    default:
      return "other";
  }
}

const CHATGPT_PLANS: Record<string, SubscriptionPlan> = {
  free: "free",
  go: "chatgpt_go",
  plus: "chatgpt_plus",
  pro: "chatgpt_pro",
  team: "chatgpt_business",
  business: "chatgpt_business",
  enterprise: "chatgpt_enterprise",
  edu: "chatgpt_edu",
};

/** Codex の auth.json から */
export function codexPlan(auth: unknown): SubscriptionPlan | null {
  if (typeof auth !== "object" || auth === null) return null;
  const a = auth as { auth_mode?: unknown; tokens?: { id_token?: unknown } };
  if (a.auth_mode === "apikey") return "none";
  if (a.auth_mode !== "chatgpt") return null;
  const token = a.tokens?.id_token;
  if (typeof token !== "string") return null;
  try {
    const payload = token.split(".")[1];
    if (payload === undefined) return null;
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<string, unknown>;
    const plan = (claims["https://api.openai.com/auth"] as { chatgpt_plan_type?: unknown } | undefined)?.chatgpt_plan_type;
    if (typeof plan !== "string") return null;
    return CHATGPT_PLANS[plan] ?? "other";
  } catch {
    return null;
  }
}

interface CacheEntry {
  mtimeMs: number;
  size: number;
  plan: SubscriptionPlan | null;
}

function cachePath(paths: Paths): string {
  return join(paths.stateDir, "subscription.json");
}

function readCache(paths: Paths): Partial<Record<Tool, CacheEntry>> {
  try {
    return JSON.parse(readFileSync(cachePath(paths), "utf8")) as Partial<Record<Tool, CacheEntry>>;
  } catch {
    return {};
  }
}

export function detectSubscription(paths: Paths, tool: Tool | "antigravity"): SubscriptionPlan | null {
  // Antigravity（Google のサブスク）の読み方はまだ分からないので、送らない（ADR 0037 §5）
  if (tool === "antigravity") return null;
  const file = tool === "codex" ? join(paths.codexHome, "auth.json") : paths.claudeJson;
  let stat: { mtimeMs: number; size: number };
  try {
    stat = statSync(file);
  } catch {
    // ファイルがない：Claude Code は API キーだけで使っていることがある。決めつけずに送らない
    return null;
  }
  const cache = readCache(paths);
  const hit = cache[tool];
  if (hit !== undefined && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return hit.plan;
  let plan: SubscriptionPlan | null;
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    plan = tool === "codex" ? codexPlan(parsed) : claudePlan(parsed);
  } catch {
    plan = null;
  }
  try {
    writeFileAtomic(cachePath(paths), JSON.stringify({ ...cache, [tool]: { mtimeMs: stat.mtimeMs, size: stat.size, plan } }));
  } catch {
    // 覚えておけなくても、次にまた読めばよい
  }
  return plan;
}
