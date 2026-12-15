import { afterEach, describe, expect, it, vi } from "vitest";
import { all, first, run } from "../src/db.ts";
import { applyGitHubEvent } from "../src/domain/github-events.ts";
import { coauthorTool, importPrDetails } from "../src/domain/pr-details.ts";
import { extractEvent } from "../src/github/extract.ts";
import { grantAccess, ingestJob, seedProject, seedUser, snapshot, testEnv, testPrivateKeyPem } from "./helpers.ts";

afterEach(() => vi.restoreAllMocks());

const NOW = "2026-10-08T00:00:00.000Z";

async function setup() {
  const { env: base, jobs } = testEnv();
  const env = { ...base, GITHUB_APP_PRIVATE_KEY: await testPrivateKeyPem() };
  const project = await seedProject(env);
  await run(
    env.DB,
    `INSERT INTO pull_requests (project_id, number, github_pr_id, state, opened_at, updated_at) VALUES (?, 5, 500, 'merged', ?, ?)`,
    project.id,
    NOW,
    NOW,
  );
  return { env, jobs, project };
}

const repoPayload = (p: { githubRepoId: number; fullName: string }) => ({
  repository: { id: p.githubRepoId, full_name: p.fullName, private: true },
  installation: { id: 77 },
});

describe("PR details for ACEM validation", () => {
  it("detects AI co-authors from commit trailers", () => {
    expect(coauthorTool("fix\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>")).toBe("claude");
    expect(coauthorTool("feat: x\nCo-authored-by: Codex <codex@openai.com>")).toBe("codex");
    expect(coauthorTool("feat: x\nCo-authored-by: Alice <a@example.com>")).toBeNull();
  });

  it("stores effective lines per language and per-commit origins, without paths or messages", async () => {
    const { env, project } = await setup();
    // セッションで作ったコミット（CLI が送ったもの）
    const user = await seedUser(env);
    const hmac = await grantAccess(env, user, project);
    await ingestJob(env, user, [snapshot({ repoHmac: hmac, commits: ["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"] })]);

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes("/access_tokens")) return Response.json({ token: "ghs_x", expires_at: "2099-01-01T00:00:00Z" });
      if (url.includes("/pulls/5/files"))
        return Response.json([
          { filename: "src/login.ts", additions: 120, deletions: 10 },
          { filename: "pnpm-lock.yaml", additions: 3000, deletions: 2500 },
          { filename: "docs/login.md", additions: 20, deletions: 0 },
        ]);
      if (url.includes("/pulls/5/commits"))
        return Response.json([
          { sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", commit: { message: "feat: ログイン", author: { date: NOW }, committer: { date: NOW } }, author: { id: 9 } },
          { sha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", commit: { message: "fix\n\nCo-Authored-By: Claude <noreply@anthropic.com>", author: { date: NOW }, committer: { date: NOW } }, author: { id: 9 } },
          { sha: "cccccccccccccccccccccccccccccccccccccccc", commit: { message: "手で直した", author: { date: NOW }, committer: { date: NOW } }, author: { id: 9 } },
        ]);
      if (/\/commits\/[abc]{40}$/.test(url)) return Response.json({ files: [{ filename: "src/login.ts", additions: 7, deletions: 3 }, { filename: "yarn.lock", additions: 900, deletions: 0 }] });
      return new Response("not found", { status: 404 });
    });
    await importPrDetails(env, project.id, 5);

    const pr = await first<Record<string, unknown>>(env.DB, "SELECT effective_additions, effective_deletions, effective_files, size, lines_rules_version FROM pull_requests WHERE project_id = ? AND number = 5", project.id);
    expect(pr).toMatchObject({ effective_additions: 140, effective_deletions: 10, effective_files: 2, size: "M" });
    const langs = await all<{ language: string; additions: number }>(env.DB, "SELECT language, additions FROM pr_lang_lines WHERE project_id = ? ORDER BY language", project.id);
    expect(langs).toEqual([
      { language: "markdown", additions: 20 },
      { language: "typescript", additions: 120 },
    ]);
    const commits = await all<{ sha: string; origin: string; coauthor_tool: string | null; additions: number }>(
      env.DB,
      "SELECT sha, origin, coauthor_tool, additions FROM pr_commits WHERE project_id = ? ORDER BY sha",
      project.id,
    );
    expect(commits.map((c) => [c.sha, c.origin, c.coauthor_tool, c.additions])).toEqual([
      ["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "session", null, 7],
      ["bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "coauthor", "claude", 7],
      ["cccccccccccccccccccccccccccccccccccccccc", "human", null, 7],
    ]);
    const stored = JSON.stringify(await all(env.DB, "SELECT * FROM pr_commits")) + JSON.stringify(await all(env.DB, "SELECT * FROM pr_lang_lines"));
    expect(stored).not.toContain("login.ts");
    expect(stored).not.toContain("手で直した");
  });

  it("queues PR details on close and records review-request times", async () => {
    const { env, jobs, project } = await setup();
    const pr = (action: string, extra: Record<string, unknown> = {}) =>
      extractEvent("pull_request", {
        action,
        ...repoPayload(project),
        pull_request: { id: 500, number: 5, state: "open", merged: false, created_at: NOW, updated_at: "2026-10-08T01:00:00Z", head: { ref: "x" }, user: { id: 9 }, labels: [], body: "", title: "t", ...extra },
      });
    const requested = pr("review_requested");
    if (requested === null) throw new Error("not extracted");
    await applyGitHubEvent(env, requested, NOW);
    expect(await all(env.DB, "SELECT action, occurred_at FROM pr_events WHERE project_id = ?", project.id)).toEqual([
      { action: "review_requested", occurred_at: "2026-10-08T01:00:00Z" },
    ]);
    const closed = pr("closed", { state: "closed", closed_at: NOW });
    if (closed === null) throw new Error("not extracted");
    await applyGitHubEvent(env, closed, NOW);
    expect(jobs).toContainEqual({ type: "pr_details", projectId: project.id, number: 5 });
  });

  it("counts review comments and stores CI runs with hashed names", async () => {
    const { env, project } = await setup();
    const comment = extractEvent("pull_request_review_comment", { action: "created", ...repoPayload(project), pull_request: { number: 5 }, comment: { body: "ここを直して" } });
    if (comment === null) throw new Error("not extracted");
    await applyGitHubEvent(env, comment, NOW);
    await applyGitHubEvent(env, comment, NOW);
    expect((await first<{ review_comments: number }>(env.DB, "SELECT review_comments FROM pull_requests WHERE project_id = ? AND number = 5", project.id))?.review_comments).toBe(2);

    const check = (conclusion: string | null, status: string) =>
      extractEvent("check_run", {
        action: "completed",
        ...repoPayload(project),
        check_run: { id: 42, name: "deploy-secret-project", head_sha: "abc", status, conclusion, started_at: NOW, completed_at: conclusion === null ? null : NOW, app: { id: 15368 }, pull_requests: [{ number: 5 }] },
      });
    for (const e of [check(null, "in_progress"), check("failure", "completed")]) {
      if (e === null) throw new Error("not extracted");
      await applyGitHubEvent(env, e, NOW);
    }
    const row = await first<Record<string, unknown>>(env.DB, "SELECT * FROM pr_checks WHERE project_id = ?", project.id);
    expect(row).toMatchObject({ check_run_id: 42, pr_number: 5, conclusion: "failure", head_sha: "abc", app_id: 15368 });
    expect(JSON.stringify(row)).not.toContain("deploy-secret-project");
  });
});
