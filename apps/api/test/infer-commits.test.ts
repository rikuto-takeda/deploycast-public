import { describe, expect, it } from "vitest";
import { all, run } from "../src/db.ts";
import { inferSessionCommits } from "../src/domain/infer-commits.ts";
import { newId } from "../src/lib/crypto.ts";
import { grantAccess, ingestJob, seedProject, seedUser, snapshot, testEnv } from "./helpers.ts";

const hex = (c: string) => c.repeat(40);
const A1 = hex("a"), A2 = hex("b"), B1 = hex("c"), B2 = hex("d"), B3 = hex("e"), B4 = hex("f");
const U1 = hex("1"), U2 = hex("2"), U3 = hex("3");

const turn = (index: number, startedAt: string, endedAt: string) => ({
  index,
  startedAt,
  endedAt,
  usage: { inputTokens: 0, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0, requests: 1, maxContextTokens: 0, subagentRequests: 0, subagentTokens: 0 },
});

describe("inferring commits the CLI missed (ADR 0030 §3)", () => {
  it("links the owner's AI co-authored commits made during the session's prompts, and lets the CLI take over later", async () => {
    const { env } = testEnv();
    const user = await seedUser(env);
    const other = await seedUser(env);
    const project = await seedProject(env, `me/infer-${newId().slice(0, 6)}`);
    const hmac = await grantAccess(env, user, project);
    const sid = `infer-${newId()}`;
    await ingestJob(env, user, [
      snapshot({ sessionId: sid, repoHmac: hmac, turns: [turn(0, "2026-10-15T02:00:00.000Z", "2026-10-15T02:10:00.000Z"), turn(1, "2026-10-15T03:00:00.000Z", "2026-10-15T03:05:00.000Z")] }),
    ]);
    const ref = (sha: string, at: string, author: number, tool: string | null) =>
      run(
        env.DB,
        "INSERT INTO commit_refs (project_id, sha, pushed_at, author_github_id, committed_at, coauthor_tool) VALUES (?, ?, ?, ?, ?, ?)",
        project.id,
        sha,
        at,
        author,
        at,
        tool,
      );
    await ref(A1, "2026-10-15T02:09:00.000Z", user.githubUserId, "claude"); // 補う
    await ref(A2, "2026-10-15T03:09:00.000Z", user.githubUserId, "claude"); // 最後のプロンプトの終わり＋5分以内
    await ref(B1, "2026-10-15T03:20:00.000Z", user.githubUserId, "claude"); // 時間の外
    await ref(B2, "2026-10-15T02:30:00.000Z", user.githubUserId, null); // AI の印がない
    await ref(B3, "2026-10-15T02:30:00.000Z", other.githubUserId, "claude"); // ほかの人
    await ref(B4, "2026-10-15T02:30:00.000Z", user.githubUserId, "codex"); // ツールが違う
    expect(await inferSessionCommits(env.DB, project.id)).toBe(2);
    expect(await all(env.DB, "SELECT sha, source FROM session_commits WHERE session_id = ? ORDER BY sha", sid)).toEqual([
      { sha: A1, source: "inferred" },
      { sha: A2, source: "inferred" },
    ]);
    expect(await inferSessionCommits(env.DB, project.id)).toBe(0);

    // 作成者が分からないコミット：push した人が持ち主なら補う。push した人も分からなければ、その時間のセッションが1人だけのとき
    await run(
      env.DB,
      `INSERT INTO commit_refs (project_id, sha, pushed_at, author_github_id, pusher_github_id, committed_at, coauthor_tool)
       VALUES (?, ?, 'x', NULL, ?, '2026-10-15T02:05:00.000Z', 'claude'), (?, ?, 'x', NULL, ?, '2026-10-15T02:05:00.000Z', 'claude'), (?, ?, 'x', NULL, NULL, '2026-10-15T02:06:00.000Z', 'claude')`,
      project.id, U1, user.githubUserId, project.id, U2, other.githubUserId, project.id, U3,
    );
    expect(await inferSessionCommits(env.DB, project.id)).toBe(2);
    expect(await all(env.DB, "SELECT sha FROM session_commits WHERE session_id = ? AND sha IN (?, ?, ?) ORDER BY sha", sid, U1, U2, U3)).toEqual([{ sha: U1 }, { sha: U3 }]);

    // CLI があとから別のセッションで A1 を送ってきたら、そちらを使う
    const later = `infer-${newId()}`;
    await ingestJob(env, user, [snapshot({ sessionId: later, repoHmac: hmac, commits: [A1] })]);
    expect(await all(env.DB, "SELECT session_id, source FROM session_commits WHERE sha = ?", A1)).toEqual([{ session_id: later, source: "cli" }]);
  });
});
