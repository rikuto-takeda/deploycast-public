import { describe, expect, it } from "vitest";
import { featureActuals } from "../src/estimate/actuals.ts";

const NOW = "2026-12-01T00:00:00.000Z";

describe("feature actuals: CLI judgements next to Git signals (ADR 0015)", () => {
  it("counts human fixes, spec changes and self-corrections, drops human fixes from first-pass tokens, and lines up Git signals", () => {
    const session = (id: string, startedAt: string, prNumber: number | null) => ({
      id, startedAt, costMicro: 0, activeSeconds: 0, failed: false, branch: "b", issueNumber: null, prNumber,
    });
    const input = {
      project: { id: "p", fullName: "a/b" },
      now: NOW,
      plan: "ready" as const,
      features: [
        { id: "f1", ordinal: 1, name: "x", estTokensIn: 1, estTokensOut: 1, userState: null, userStateAt: null },
        { id: "f2", ordinal: 2, name: "y", estTokensIn: 1, estTokensOut: 1, userState: null, userStateAt: null },
      ],
      sessions: [session("s1", "2026-11-01T00:00:00.000Z", 7), session("s2", "2026-11-05T00:00:00.000Z", null)],
      usage: [],
      sessionCommits: [{ sessionId: "s2", sha: "c2" }],
      commitLinks: [],
      branchLinks: [{ branch: "b", featureId: "f1" }],
      taskLinks: [{ kind: "pr" as const, number: 8, featureId: "f1" }],
      issues: [],
      milestones: [],
    };
    const turn = (session_id: string, over: Record<string, unknown>) => ({
      session_id, interrupted: 0, tools_not_completed: 0, auto_denials: 0, tokens_in: 100, tokens_out: 10, tokens_cache_read: 0, tokens_cache_write: 0,
      self_corrections: 0, prompt_check: "none", intent: null, ...over,
    });
    const turns = [
      turn("s1", {}),
      turn("s1", { prompt_check: "keyword", intent: "human_fix", self_corrections: 2 }),
      turn("s1", { prompt_check: "same_work", intent: "spec_change" }),
      turn("s2", { prompt_check: "keyword", intent: "human_fix", self_corrections: 1 }),
    ];
    const git = {
      reviews: [
        { pr_number: 7, state: "changes_requested" },
        { pr_number: 8, state: "changes_requested" },
        { pr_number: 8, state: "approved" },
        { pr_number: 99, state: "changes_requested" },
      ],
      checks: [
        { pr_number: 7, head_sha: "x", conclusion: "failure" },
        { pr_number: null, head_sha: "c2", conclusion: "timed_out" },
        { pr_number: 8, head_sha: "y", conclusion: "success" },
        { pr_number: 99, head_sha: "z", conclusion: "failure" },
      ],
      prs: [
        { number: 8, reverted_at: "2026-11-10T00:00:00.000Z" },
        { number: 7, reverted_at: null },
      ],
      wbsVersions: [{ created_at: "2026-10-01T00:00:00.000Z" }, { created_at: "2026-11-03T00:00:00.000Z" }],
    };
    const byId = new Map(featureActuals(input, [], turns, [], [], git).map((a) => [a.featureId, a]));
    const f1 = byId.get("f1");
    expect(f1?.checks).toEqual({
      turns: 4,
      turnsHumanFix: 2,
      turnsSpecChange: 1,
      selfCorrections: 3,
      gitChangesRequested: 2,
      gitCiFailures: 2,
      gitReverts: 1,
      specUpdates: 1,
    });
    // 人の却下による修正のターンは「1回目の作業」に入れない。仕様変更は入れる
    expect(f1).toMatchObject({ baseTokensIn: 200, baseTokensOut: 20 });
    // 版4より前の CLI のターンしかない機能は、CLI 側の判定を null（記録なし）にする
    expect(byId.get("f2")?.checks).toMatchObject({ turns: 0, turnsHumanFix: null, selfCorrections: null });
  });
});
