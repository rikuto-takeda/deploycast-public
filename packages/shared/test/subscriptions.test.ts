import { describe, expect, it } from "vitest";
import { ingestRequestSchema } from "../src/ingest-schema.ts";
import { subscriptionPrice } from "../src/subscriptions.ts";

describe("subscriptionPrice", () => {
  it("gives the monthly price of plans with one price, and null for the rest", () => {
    expect(subscriptionPrice("claude_max_5x", "2026-10")).toBe(100_000_000);
    expect(subscriptionPrice("chatgpt_plus", "2026-10")).toBe(20_000_000);
    expect(subscriptionPrice("free", "2026-10")).toBe(0);
    for (const plan of ["none", "claude_team", "chatgpt_pro", "chatgpt_business", "other"] as const) expect(subscriptionPrice(plan, "2026-10")).toBeNull();
  });

  it("uses the oldest price for months before the table", () => {
    expect(subscriptionPrice("claude_pro", "2026-04")).toBe(20_000_000);
  });
});

describe("subscription in the snapshot", () => {
  const base = (subscription: unknown) => ({
    schemaVersion: 6,
    sessions: [
      {
        sessionId: "s1",
        toolName: "claude-code",
        toolVersion: "2.1.0",
        modelId: "claude-opus-5-5",
        startedAt: "2026-10-10T00:00:00.000Z",
        endedAt: null,
        endReason: null,
        startSource: null,
        repoHmac: null,
        branch: null,
        headCommit: null,
        commits: [],
        filesChanged: 0,
        linesAdded: 0,
        linesDeleted: 0,
        toolCalls: 0,
        toolErrors: 0,
        userTurns: 0,
        usageStatus: "ok",
        usage: [],
        turns: [],
        modelSwitches: [],
        failures: [],
        recordedAt: "2026-10-10T00:00:00.000Z",
        ...(subscription === undefined ? {} : { subscription }),
      },
    ],
  });

  it("keeps known plan names, turns unknown ones into other, and may be left out", () => {
    expect(ingestRequestSchema.parse(base("claude_max_20x")).sessions[0]?.subscription).toBe("claude_max_20x");
    expect(ingestRequestSchema.parse(base("someone@example.com")).sessions[0]?.subscription).toBe("other");
    expect(ingestRequestSchema.parse(base(undefined)).sessions[0]?.subscription).toBeUndefined();
  });
});
