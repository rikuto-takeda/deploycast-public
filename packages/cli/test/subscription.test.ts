import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { claudePlan, codexPlan, detectSubscription } from "../src/subscription.ts";
import { tempPaths } from "./helpers.ts";

const jwt = (claims: object) => `eyJhbGciOiJSUzI1NiJ9.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.signature`;

const account = (fields: object) => ({
  oauthAccount: { emailAddress: "taro@example.com", organizationName: "SECRET-ORG", accountUuid: "u-1", ...fields },
});

describe("claudePlan", () => {
  it("reads Pro, Max 5x/20x, Team and Enterprise", () => {
    expect(claudePlan(account({ organizationType: "claude_pro" }))).toBe("claude_pro");
    expect(claudePlan(account({ organizationType: "claude_max", userRateLimitTier: "default_claude_max_5x" }))).toBe("claude_max_5x");
    expect(claudePlan(account({ organizationType: "claude_max", userRateLimitTier: "default_claude_max_20x" }))).toBe("claude_max_20x");
    expect(claudePlan(account({ organizationType: "claude_team" }))).toBe("claude_team");
    expect(claudePlan(account({ organizationType: "claude_enterprise", userRateLimitTier: "default_claude_max_5x" }))).toBe("claude_enterprise");
  });

  it("treats no login as API, unknown types as other, and broken files as unreadable", () => {
    expect(claudePlan({ numStartups: 3 })).toBe("none");
    expect(claudePlan(account({ organizationType: "claude_something_new" }))).toBe("other");
    expect(claudePlan(account({}))).toBeNull();
    expect(claudePlan("text")).toBeNull();
  });
});

describe("codexPlan", () => {
  it("reads the ChatGPT plan from the id token, and API keys as none", () => {
    const auth = (plan: string) => ({ auth_mode: "chatgpt", OPENAI_API_KEY: null, tokens: { id_token: jwt({ email: "taro@example.com", "https://api.openai.com/auth": { chatgpt_plan_type: plan } }), access_token: "SECRET" } });
    expect(codexPlan(auth("plus"))).toBe("chatgpt_plus");
    expect(codexPlan(auth("pro"))).toBe("chatgpt_pro");
    expect(codexPlan(auth("team"))).toBe("chatgpt_business");
    expect(codexPlan(auth("brand-new"))).toBe("other");
    expect(codexPlan({ auth_mode: "apikey", OPENAI_API_KEY: "sk-SECRET" })).toBe("none");
    expect(codexPlan({ auth_mode: "chatgpt", tokens: { id_token: "not-a-jwt" } })).toBeNull();
  });
});

describe("detectSubscription", () => {
  it("returns only the plan name, and re-reads when the file changes", () => {
    const paths = tempPaths();
    expect(detectSubscription(paths, "claude-code")).toBeNull();
    mkdirSync(dirname(paths.claudeJson), { recursive: true });
    writeFileSync(paths.claudeJson, JSON.stringify(account({ organizationType: "claude_pro" })));
    expect(detectSubscription(paths, "claude-code")).toBe("claude_pro");
    writeFileSync(paths.claudeJson, JSON.stringify(account({ organizationType: "claude_max", userRateLimitTier: "default_claude_max_20x", extra: "x".repeat(10) })));
    expect(detectSubscription(paths, "claude-code")).toBe("claude_max_20x");

    mkdirSync(paths.codexHome, { recursive: true });
    writeFileSync(join(paths.codexHome, "auth.json"), JSON.stringify({ auth_mode: "chatgpt", tokens: { id_token: jwt({ "https://api.openai.com/auth": { chatgpt_plan_type: "go" } }) } }));
    expect(detectSubscription(paths, "codex")).toBe("chatgpt_go");
  });
});
