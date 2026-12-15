import { describe, expect, it } from "vitest";
import { ingestRequestSchema, type SessionSnapshot } from "../src/ingest-schema.ts";

function snapshot(overrides: Partial<SessionSnapshot> = {}): Record<string, unknown> {
  return {
    sessionId: "s-1",
    toolName: "claude-code",
    toolVersion: "2.1.290",
    modelId: "claude-opus-5-5",
    startedAt: "2026-10-06T10:00:00Z",
    endedAt: null,
    endReason: null,
    startSource: "startup",
    repoHmac: "a".repeat(64),
    branch: "123-fix-login",
    headCommit: "abc1234",
    commits: [],
    filesChanged: 2,
    linesAdded: 10,
    linesDeleted: 3,
    toolCalls: 5,
    toolErrors: 0,
    userTurns: 2,
    usageStatus: "ok",
    usage: [
      {
        modelId: "claude-opus-5-5",
        inputTokens: 100,
        outputTokens: 50,
        cacheReadTokens: 1000,
        cacheWrite5mTokens: 0,
        cacheWrite1hTokens: 200,
        requests: 3,
      },
    ],
    turns: [{ index: 0, startedAt: "2026-10-06T10:00:00Z", endedAt: "2026-10-06T10:01:00Z" }],
    modelSwitches: [],
    failures: [],
    recordedAt: "2026-10-06T10:01:00Z",
    ...overrides,
  };
}

describe("ingestRequestSchema", () => {
  it("accepts a valid snapshot and fills defaults", () => {
    const parsed = ingestRequestSchema.parse({ schemaVersion: 1, sessions: [snapshot()] });
    expect(parsed.sessions[0]?.usage[0]).toMatchObject({ speed: "standard", inferenceGeo: null, thinkingTokens: null });
  });

  it("strips unknown keys such as message content", () => {
    const parsed = ingestRequestSchema.parse({
      schemaVersion: 1,
      sessions: [{ ...snapshot(), lastAssistantMessage: "secret code" }],
    });
    expect(JSON.stringify(parsed)).not.toContain("secret code");
  });

  it.each([
    ["negative tokens", { usage: [{ modelId: "m", inputTokens: -1, outputTokens: 0, cacheReadTokens: 0, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0, requests: 0 }] }],
    ["absurd tokens", { usage: [{ modelId: "m", inputTokens: 1e12, outputTokens: 0, cacheReadTokens: 0, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0, requests: 0 }] }],
    ["plain repo name", { repoHmac: "github.com/o/r" }],
    ["non-UTC-like date", { startedAt: "yesterday" }],
    ["unknown tool", { toolName: "cursor" }],
  ] as const)("rejects %s", (_, overrides) => {
    const result = ingestRequestSchema.safeParse({ schemaVersion: 1, sessions: [snapshot(overrides as Partial<SessionSnapshot>)] });
    expect(result.success).toBe(false);
  });

  it("accepts versions 1 to 7 and rejects unknown ones", () => {
    expect(ingestRequestSchema.safeParse({ schemaVersion: 1, sessions: [snapshot()] }).success).toBe(true);
    expect(ingestRequestSchema.safeParse({ schemaVersion: 2, sessions: [snapshot()] }).success).toBe(true);
    expect(ingestRequestSchema.safeParse({ schemaVersion: 3, sessions: [snapshot()] }).success).toBe(true);
    expect(ingestRequestSchema.safeParse({ schemaVersion: 4, sessions: [snapshot()] }).success).toBe(true);
    expect(ingestRequestSchema.safeParse({ schemaVersion: 5, sessions: [snapshot()] }).success).toBe(true);
    expect(ingestRequestSchema.safeParse({ schemaVersion: 6, sessions: [snapshot()] }).success).toBe(true);
    expect(ingestRequestSchema.safeParse({ schemaVersion: 7, sessions: [snapshot()] }).success).toBe(true);
    expect(ingestRequestSchema.safeParse({ schemaVersion: 8, sessions: [snapshot()] }).success).toBe(true);
    expect(ingestRequestSchema.safeParse({ schemaVersion: 9, sessions: [snapshot()] }).success).toBe(false);
  });

  it("accepts when the recorder started watching, and turns counted from the conversation log (version 8, ADR 0034)", () => {
    const base = snapshot();
    const s = { ...base, observedFrom: "2026-10-08T10:00:00.000Z", turns: [{ index: 0, startedAt: "2026-10-01T10:00:00.000Z", endedAt: null, source: "transcript" }] };
    expect(ingestRequestSchema.safeParse({ schemaVersion: 8, sessions: [s] }).success).toBe(true);
    expect(ingestRequestSchema.safeParse({ schemaVersion: 8, sessions: [{ ...s, turns: [{ ...s.turns[0], source: "guess" }] }] }).success).toBe(false);
  });

  it("accepts the CLI version and rejects anything that is not a version number (version 7, ADR 0033)", () => {
    expect(ingestRequestSchema.safeParse({ schemaVersion: 7, sessions: [snapshot({ cliVersion: "0.1.7" })] }).success).toBe(true);
    expect(ingestRequestSchema.safeParse({ schemaVersion: 7, sessions: [snapshot({ cliVersion: "0.0.0-dev" })] }).success).toBe(true);
    expect(ingestRequestSchema.safeParse({ schemaVersion: 7, sessions: [snapshot({ cliVersion: "my secret text" })] }).success).toBe(false);
  });

  it("accepts feature marks with numbers only (version 5, ADR 0019)", () => {
    const mark = { turnIndex: 0, feature: 3, kind: "declare", at: "2026-10-08T10:00:00.000Z" };
    const withMarks = (marks: unknown[]) => ({ schemaVersion: 5, sessions: [{ ...snapshot(), featureMarks: marks }] });
    expect(ingestRequestSchema.safeParse(withMarks([mark])).success).toBe(true);
    expect(ingestRequestSchema.safeParse(withMarks([{ ...mark, feature: "ログイン" }])).success).toBe(false);
    expect(ingestRequestSchema.safeParse(withMarks([{ ...mark, kind: "abandon" }])).success).toBe(false);
  });

  it("leaves version 2 turn fields absent (not zero) when an older CLI omits them", () => {
    const parsed = ingestRequestSchema.parse({ schemaVersion: 1, sessions: [snapshot()] });
    const turn = parsed.sessions[0]?.turns[0];
    expect(turn).toBeDefined();
    expect(turn?.toolCalls).toBeUndefined();
    expect(turn?.usage).toBeUndefined();
  });
});
