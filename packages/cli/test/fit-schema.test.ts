import { describe, expect, it } from "vitest";
import { fitToSchema } from "../src/session.ts";

const base = {
  sessionId: "s1",
  toolName: "claude-code",
  toolVersion: "2.1.290",
  modelId: "claude-opus-5-5",
  startedAt: "2026-11-05T00:00:00.000Z",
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
  recordedAt: "2026-11-05T00:10:00.000Z",
};
const turn = (i: number) => ({ index: i, startedAt: new Date(Date.UTC(2026, 10, 5, 0, 0, i)).toISOString(), endedAt: null });

describe("fitting a snapshot to the schema instead of dropping the session (A6)", () => {
  it("keeps a valid snapshot as it is", () => {
    expect(fitToSchema(base).sessionId).toBe("s1");
  });

  it("cuts a too long branch name, keeps the newest turns, and clamps numbers out of range", () => {
    const s = fitToSchema({ ...base, branch: "b".repeat(300), turns: Array.from({ length: 10_005 }, (_, i) => turn(i)), toolCalls: -3 });
    expect(s.branch).toHaveLength(255);
    expect(s.turns).toHaveLength(10_000);
    expect(s.turns[0]?.index).toBe(5);
    expect(s.toolCalls).toBe(0);
  });

  it("drops only the broken items of a list, once each, even when one item has several problems", () => {
    const broken = { ...turn(1), startedAt: "not a date", index: "x" };
    const s = fitToSchema({ ...base, turns: [turn(0), broken, turn(2), turn(3)] });
    expect(s.turns.map((t) => t.index)).toEqual([0, 2, 3]);
  });

  it("still refuses what cannot be fixed", () => {
    expect(() => fitToSchema({ ...base, sessionId: undefined })).toThrow();
  });
});
