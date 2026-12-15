import { afterEach, describe, expect, it, vi } from "vitest";
import { all, first, run } from "../src/db.ts";
import { projectCoverage, recordFeatureCoverage } from "../src/estimate/coverage.ts";
import { handleJob } from "../src/queue/consumer.ts";
import { dumpDatabase, seedProject, seedUser, signedWebhook, testEnv, testPrivateKeyPem } from "./helpers.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("record coverage (ADR 0021)", () => {
  it("finds commits by people who do not record, per feature, without storing their login", async () => {
    const { env: base, jobs } = testEnv();
    const env = { ...base, GITHUB_APP_PRIVATE_KEY: await testPrivateKeyPem() };
    const me = await seedUser(env);
    const project = await seedProject(env);
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes("/app/installations/77/access_tokens")) return Response.json({ token: "ghs_x" });
      if (url.endsWith("/users/other-dev")) return Response.json({ id: 9001, login: "other-dev" });
      return new Response("not found", { status: 404 });
    });
    const later = new Date(Date.now() + 60_000).toISOString();
    const res = await signedWebhook(env, "push", {
      ref: "refs/heads/feature-x",
      sender: { id: me.githubUserId, login: `user${me.githubUserId}` },
      commits: [
        { id: "1".repeat(40), message: "feat: a", timestamp: later, author: { username: `user${me.githubUserId}` } },
        { id: "2".repeat(40), message: "feat: b\n\nCo-Authored-By: Claude <noreply@anthropic.com>", timestamp: later, author: { username: "other-dev" } },
        { id: "3".repeat(40), message: "feat: c", timestamp: later, author: { name: "no account" } },
        // PC をつないでいても、記録できないツール（Cursor）で作ったものは記録が抜けている
        { id: "4".repeat(40), message: "feat: d\n\nCo-authored-by: Cursor Agent <cursoragent@cursor.com>", timestamp: later, author: { username: `user${me.githubUserId}` } },
      ],
      repository: { id: project.githubRepoId, full_name: project.fullName, private: true },
      installation: { id: 77 },
    });
    expect(res.status).toBe(200);
    for (const job of jobs) await handleJob(job, env);

    expect(await all(env.DB, "SELECT sha, author_github_id, coauthor_tool FROM commit_refs WHERE project_id = ? ORDER BY sha", project.id)).toEqual([
      { sha: "1".repeat(40), author_github_id: me.githubUserId, coauthor_tool: null },
      { sha: "2".repeat(40), author_github_id: 9001, coauthor_tool: "claude" },
      { sha: "3".repeat(40), author_github_id: null, coauthor_tool: null },
      { sha: "4".repeat(40), author_github_id: me.githubUserId, coauthor_tool: "cursor" },
    ]);
    expect(await dumpDatabase(env)).not.toContain("other-dev");

    await run(env.DB, "INSERT INTO wbs_versions (id, project_id, created_at, docs_count, docs_bytes, open_issues_count, model_id, prompt_version, status) VALUES ('cv', ?, '2026-10-01', 1, 1, 0, 'm', 'p', 'ok')", project.id);
    await run(env.DB, "INSERT INTO wbs_features (id, wbs_version_id, project_id, ordinal, name_enc) VALUES ('cf', 'cv', ?, 1, 'x')", project.id);
    for (const sha of ["1", "2", "3", "4"]) {
      await run(env.DB, "INSERT OR REPLACE INTO commit_feature_links (project_id, sha, feature_id, model_id, linked_at) VALUES (?, ?, 'cf', 'm', ?)", project.id, sha.repeat(40), later);
    }
    await recordFeatureCoverage(env.DB, project.id, later);
    expect(await first(env.DB, "SELECT commits, commits_unrecorded, commits_unrecorded_ai, commits_unknown_author, authors, authors_unrecorded FROM feature_coverage WHERE feature_id = 'cf'")).toEqual({
      commits: 4,
      commits_unrecorded: 3,
      commits_unrecorded_ai: 2,
      commits_unknown_author: 1,
      authors: 2,
      authors_unrecorded: 2,
    });
    const cov = await projectCoverage(env.DB, project.id, "2026-01-01T00:00:00Z");
    // PC をつないでいる人には、つなぐよう頼まない
    expect(cov.unrecorded).toEqual([9001]);
    expect(cov.authors.sort()).toEqual([me.githubUserId, 9001].sort());
  });
});
