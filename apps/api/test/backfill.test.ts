import { afterEach, describe, expect, it, vi } from "vitest";
import { all, run } from "../src/db.ts";
import { BACKFILL_COMMITS, backfillProject } from "../src/domain/github-events.ts";
import { projectCoverage } from "../src/estimate/coverage.ts";
import { seedProject, testEnv, testPrivateKeyPem } from "./helpers.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("backfill", () => {
  it("imports existing issues and pull requests without storing titles", async () => {
    const { env: base } = testEnv();
    const env = { ...base, GITHUB_APP_PRIVATE_KEY: await testPrivateKeyPem() };
    const project = await seedProject(env, "me/sandbox");
    const calls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input instanceof Request ? input.url : input);
      calls.push(url);
      if (url.includes("/access_tokens")) return Response.json({ token: "ghs_x" });
      if (url.includes("/repos/me/sandbox/issues")) {
        return Response.json([
          { number: 1, id: 101, title: "SECRET-ISSUE", body: "", state: "open", labels: [{ name: "bug" }], created_at: "2026-10-01T00:00:00Z", updated_at: "2026-10-01T00:00:00Z" },
          { number: 2, id: 102, title: "a PR", body: "", state: "open", labels: [], pull_request: {}, created_at: "2026-10-01T00:00:00Z", updated_at: "2026-10-01T00:00:00Z" },
        ]);
      }
      if (url.includes("/repos/me/sandbox/pulls")) {
        return Response.json([
          { number: 2, id: 202, title: "SECRET-PR", body: "Closes #1", state: "open", merged_at: null, head: { ref: "1-fix" }, user: { id: 9 }, labels: [], created_at: "2026-10-02T00:00:00Z", updated_at: "2026-10-02T00:00:00Z" },
        ]);
      }
      return new Response("not found", { status: 404 });
    });

    await backfillProject(env, project.id, new Date().toISOString());

    expect(await all(env.DB, "SELECT number, state, task_type FROM issues WHERE project_id = ?", project.id)).toEqual([
      { number: 1, state: "open", task_type: "bug" },
    ]);
    expect(await all(env.DB, "SELECT number, head_ref, closes_issues FROM pull_requests WHERE project_id = ?", project.id)).toEqual([
      { number: 2, head_ref: "1-fix", closes_issues: "[1]" },
    ]);
    expect(calls.some((u) => u.includes("/app/installations/77/access_tokens"))).toBe(true);
  });

  it("imports past commits of the default branch without messages, and links them once the feature list exists (ADR 0027)", async () => {
    const { env: base, jobs } = testEnv();
    const env = { ...base, GITHUB_APP_PRIVATE_KEY: await testPrivateKeyPem() };
    const project = await seedProject(env, "me/history");
    // push で先に届いていたコミットは上書きしない
    await run(env.DB, "INSERT INTO commit_refs (project_id, sha, pushed_at) VALUES (?, 'c2', '2026-10-09T00:00:00Z')", project.id);
    const commitsCalls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes("/access_tokens")) return Response.json({ token: "ghs_x" });
      if (url.includes("/repos/me/history/commits")) {
        commitsCalls.push(url);
        return Response.json([
          {
            sha: "c1",
            author: { id: 4242 },
            commit: { message: "feat: ログイン画面 SECRET-MESSAGE (closes #3)\n\nCo-Authored-By: Claude <noreply@anthropic.com>", committer: { date: "2026-09-01T10:00:00Z" } },
          },
          { sha: "c2", author: null, commit: { message: "fix", committer: { date: "2026-09-02T10:00:00Z" } } },
        ]);
      }
      if (url.includes("/issues") || url.includes("/pulls")) return Response.json([]);
      return new Response("not found", { status: 404 });
    });

    await backfillProject(env, project.id, "2026-10-10T00:00:00.000Z");

    expect(commitsCalls[0]).toContain("per_page=100");
    expect(BACKFILL_COMMITS).toBe(1000);
    const rows = await all(env.DB, "SELECT sha, author_github_id, committed_at, pushed_at, coauthor_tool, closes_issues, backfilled FROM commit_refs WHERE project_id = ? ORDER BY sha", project.id);
    expect(rows).toEqual([
      { sha: "c1", author_github_id: 4242, committed_at: "2026-09-01T10:00:00.000Z", pushed_at: "2026-09-01T10:00:00.000Z", coauthor_tool: "claude", closes_issues: "[3]", backfilled: 1 },
      { sha: "c2", author_github_id: null, committed_at: null, pushed_at: "2026-10-09T00:00:00Z", coauthor_tool: null, closes_issues: "[]", backfilled: 0 },
    ]);
    expect(JSON.stringify(rows)).not.toContain("SECRET-MESSAGE");
    // 機能の一覧がまだないので、対応づけの仕事は積まない
    expect(jobs.filter((j) => j.type === "link_commits")).toEqual([]);
    // 入れる前のコミットは、画面の「記録していない人」に数えない
    expect((await projectCoverage(env.DB, project.id, "2026-01-01T00:00:00Z")).unrecorded).not.toContain(4242);

    // 機能の一覧があるリポジトリを取り込み直すと、コミット・Issue をまとめて対応づける
    await run(env.DB, "INSERT INTO wbs_versions (id, project_id, created_at, docs_count, docs_bytes, open_issues_count, model_id, prompt_version, status) VALUES ('hv', ?, '2026-10-01', 1, 1, 0, 'm', 'p', 'ok')", project.id);
    await run(env.DB, "INSERT INTO wbs_features (id, wbs_version_id, project_id, ordinal, name_enc) VALUES ('hf1', 'hv', ?, 1, 'x')", project.id);
    await backfillProject(env, project.id, "2026-10-10T00:00:00.000Z");
    expect(jobs.filter((j) => j.type === "link_commits")).toEqual([{ type: "link_commits", projectId: project.id, shas: ["c2", "c1"] }]);
  });
});
