import { afterEach, describe, expect, it, vi } from "vitest";
import { all, first, run } from "../src/db.ts";
import { handleJob } from "../src/queue/consumer.ts";
import type { Job } from "../src/queue/messages.ts";
import { call, dumpDatabase, grantAccess, ingestJob, seedProject, seedUser, signedWebhook, snapshot, testEnv, testPrivateKeyPem } from "./helpers.ts";

const SECRET_TITLE = "Acme社向け 秘密の新料金プラン";
const SECRET_BODY = "顧客Acmeの請求バグ。src/billing/invoice.ts を参照\n```ts\nconst x = 1\n```";

function repoPayload(project: { githubRepoId: number; fullName: string }) {
  return {
    repository: { id: project.githubRepoId, full_name: project.fullName, private: true },
    installation: { id: 77 },
  };
}

async function deliver(e: Env, jobs: Job[], event: string, payload: unknown): Promise<void> {
  const before = jobs.length;
  const res = await signedWebhook(e, event, payload);
  expect(res.status).toBe(200);
  for (const job of jobs.slice(before)) await handleJob(job, e);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("POST /webhooks/github", () => {
  it("rejects a bad signature", async () => {
    const { env, jobs } = testEnv();
    const res = await call(env, "/webhooks/github", {
      method: "POST",
      headers: { "x-github-event": "issues", "x-hub-signature-256": "sha256=deadbeef" },
      body: "{}",
    });
    expect(res.status).toBe(401);
    expect(jobs).toHaveLength(0);
  });

  it("never queues or stores titles, bodies or commit messages", async () => {
    const { env, jobs } = testEnv();
    const project = await seedProject(env);
    await deliver(env, jobs, "issues", {
      action: "opened",
      issue: {
        number: 7,
        id: 70007,
        title: SECRET_TITLE,
        body: SECRET_BODY,
        state: "open",
        labels: [{ name: "bug" }, { name: "billing" }],
        user: { id: 1 },
        created_at: "2026-10-07T09:00:00Z",
        updated_at: "2026-10-07T09:00:00Z",
      },
      ...repoPayload(project),
    });
    await deliver(env, jobs, "push", {
      ref: "refs/heads/7-billing",
      commits: [{ id: "a".repeat(40), message: `fix: ${SECRET_TITLE}\n\nCloses #7` }],
      ...repoPayload(project),
    });

    const queued = JSON.stringify(jobs);
    const stored = await dumpDatabase(env);
    for (const secret of ["Acme", "秘密", "invoice.ts", "const x"]) {
      expect(queued).not.toContain(secret);
      expect(stored).not.toContain(secret);
    }

    const issue = await first<Record<string, unknown>>(env.DB, "SELECT * FROM issues WHERE project_id = ? AND number = 7", project.id);
    expect(issue).toMatchObject({ task_type: "bug", domain: "payment", state: "open" });
    expect(JSON.parse(String(issue?.["snapshot_features"]))).toEqual({
      titleLength: [...SECRET_TITLE].length,
      bodyLength: [...SECRET_BODY].length,
      hasCodeBlock: true,
      mentionedFiles: 1,
      labelsAtOpen: ["bug", "billing"],
      authorPriorCompleted: 0,
    });
    const ref = await first(env.DB, "SELECT closes_issues FROM commit_refs WHERE project_id = ?", project.id);
    expect(ref).toEqual({ closes_issues: "[7]" });
  });

  it("keeps the first pre-start snapshot when the issue is edited", async () => {
    const { env, jobs } = testEnv();
    const project = await seedProject(env);
    const issue = (title: string, state = "open", state_reason: string | null = null) => ({
      number: 3,
      id: 30003,
      title,
      body: "",
      state,
      state_reason,
      labels: [],
      created_at: "2026-10-07T09:00:00Z",
      updated_at: "2026-10-07T09:30:00Z",
      closed_at: state === "closed" ? "2026-10-07T12:00:00Z" : null,
    });
    await deliver(env, jobs, "issues", { action: "opened", issue: issue("short"), ...repoPayload(project) });
    await deliver(env, jobs, "issues", { action: "closed", issue: issue("a much longer edited title", "closed", "completed"), ...repoPayload(project) });
    const row = await first<{ snapshot_features: string; state_reason: string }>(
      env.DB,
      "SELECT snapshot_features, state_reason FROM issues WHERE project_id = ? AND number = 3",
      project.id,
    );
    expect(JSON.parse(row?.snapshot_features ?? "{}").titleLength).toBe(5);
    expect(row?.state_reason).toBe("completed");
  });
});

describe("pre-start size and story points", () => {
  it("follow label changes until the first session is linked, then stay fixed", async () => {
    const { env, jobs } = testEnv();
    const project = await seedProject(env);
    const user = await seedUser(env);
    const hmac = await grantAccess(env, user, project);
    const issue = (labels: string[]) => ({
      number: 3,
      id: 30003,
      title: "t",
      body: "",
      state: "open",
      labels: labels.map((name) => ({ name })),
      created_at: "2026-10-07T09:00:00Z",
      updated_at: "2026-10-07T09:30:00Z",
    });
    const read = () =>
      first<{ planned_size: string | null; story_points: number | null; size: string | null }>(
        env.DB,
        "SELECT planned_size, story_points, size FROM issues WHERE project_id = ? AND number = 3",
        project.id,
      );

    await deliver(env, jobs, "issues", { action: "opened", issue: issue(["size/S", "sp:2"]), ...repoPayload(project) });
    await deliver(env, jobs, "issues", { action: "labeled", issue: issue(["size/M", "sp:3"]), ...repoPayload(project) });
    expect(await read()).toEqual({ planned_size: "M", story_points: 3, size: null });

    // 着手（ブランチ 3-... でセッションが紐付く）
    await ingestJob(env, user, [snapshot({ repoHmac: hmac, branch: "3-work" })]);
    await deliver(env, jobs, "issues", { action: "labeled", issue: issue(["size/L", "sp:8"]), ...repoPayload(project) });
    expect(await read()).toEqual({ planned_size: "M", story_points: 3, size: null });
  });
});

describe("pull request lifecycle", () => {
  it("classifies on merge, counts follow-up fixes, marks reverts and relinks sessions", async () => {
    const { env: base, jobs } = testEnv();
    const env = { ...base, GITHUB_APP_PRIVATE_KEY: await testPrivateKeyPem() };
    const project = await seedProject(env);
    const user = await seedUser(env);
    const hmac = await grantAccess(env, user, project);

    // GitHub API：インストールトークンと PR の変更ファイル
    const files: Record<number, string[]> = {
      10: ["src/billing/invoice.ts", "src/billing/tax.ts", "test/billing.test.ts"],
      11: ["src/billing/invoice.ts"],
    };
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes("/access_tokens")) return Response.json({ token: "ghs_test" });
      const m = /\/pulls\/(\d+)\/files/.exec(url);
      if (m) return Response.json((files[Number(m[1])] ?? []).map((filename) => ({ filename })));
      return new Response("not found", { status: 404 });
    });

    // ブランチで作業したセッション（PR より先に届く）
    const s = snapshot({ repoHmac: hmac, branch: "feature-invoices" });
    await ingestJob(env, user, [s]);
    expect(await first(env.DB, "SELECT * FROM session_links WHERE session_id = ?", s.sessionId)).toBeNull();

    const pr = (number: number, extra: Record<string, unknown>) => ({
      number,
      id: 900 + number,
      title: `feat: ${SECRET_TITLE}`,
      body: "Closes #5",
      state: "closed",
      merged: true,
      head: { ref: number === 10 ? "feature-invoices" : "fix-invoice" },
      user: { id: user.githubUserId },
      labels: [],
      created_at: "2026-10-07T09:00:00Z",
      updated_at: "2026-10-07T11:00:00Z",
      additions: 120,
      deletions: 10,
      changed_files: 3,
      ...extra,
    });
    await deliver(env, jobs, "pull_request", {
      action: "closed",
      pull_request: pr(10, { merged_at: "2026-10-07T11:00:00Z", closed_at: "2026-10-07T11:00:00Z", merge_commit_sha: "b".repeat(40) }),
      ...repoPayload(project),
    });

    const merged = await first<Record<string, unknown>>(env.DB, "SELECT * FROM pull_requests WHERE project_id = ? AND number = 10", project.id);
    expect(merged).toMatchObject({ task_type: "feature", size: "M", domain: "payment", state: "merged" });
    expect(await first(env.DB, "SELECT issue_number, pr_number, method FROM session_links WHERE session_id = ?", s.sessionId)).toEqual({
      issue_number: 5,
      pr_number: 10,
      method: "branch",
    });

    // 3日後、同じファイルを直す bug 修正 PR → PR #10 の手戻りとして数える
    await deliver(env, jobs, "pull_request", {
      action: "closed",
      pull_request: pr(11, {
        title: "fix: invoice rounding",
        body: "",
        merged_at: "2026-10-10T11:00:00Z",
        closed_at: "2026-10-10T11:00:00Z",
        merge_commit_sha: "c".repeat(40),
        changed_files: 1,
      }),
      ...repoPayload(project),
    });
    expect(
      (await first<{ followup_fix_count: number }>(env.DB, "SELECT followup_fix_count FROM pull_requests WHERE project_id = ? AND number = 10", project.id))
        ?.followup_fix_count,
    ).toBe(1);

    // PR #10 のマージコミットが revert された
    await deliver(env, jobs, "push", {
      ref: "refs/heads/main",
      commits: [{ id: "d".repeat(40), message: `Revert "feat"\n\nThis reverts commit ${"b".repeat(40)}.` }],
      ...repoPayload(project),
    });
    expect(
      (await first<{ reverted_at: string | null }>(env.DB, "SELECT reverted_at FROM pull_requests WHERE project_id = ? AND number = 10", project.id))
        ?.reverted_at,
    ).not.toBeNull();

    const stored = await dumpDatabase(env);
    expect(stored).not.toContain("invoice.ts");
    expect(stored).not.toContain("秘密");
  });

  it("counts change requests as review rounds and keeps each review's state and time", async () => {
    const { env, jobs } = testEnv();
    const project = await seedProject(env);
    await run(
      env.DB,
      "INSERT INTO pull_requests (project_id, number, github_pr_id, state, opened_at, updated_at) VALUES (?, 4, 4, 'open', ?, ?)",
      project.id,
      "2026-10-07T00:00:00Z",
      "2026-10-07T00:00:00Z",
    );
    const reviews = [
      { id: 901, state: "changes_requested", submitted_at: "2026-10-07T01:00:00Z" },
      { id: 902, state: "approved", submitted_at: "2026-10-07T02:00:00Z" },
      { id: 903, state: "CHANGES_REQUESTED", submitted_at: "2026-10-07T03:00:00Z" },
    ];
    for (const r of reviews) {
      await deliver(env, jobs, "pull_request_review", {
        action: "submitted",
        review: { ...r, user: { id: 77 }, body: "秘密のレビュー本文" },
        pull_request: { number: 4 },
        ...repoPayload(project),
      });
    }
    // 却下されたレビューは状態だけ更新する（回数は増やさない）
    await deliver(env, jobs, "pull_request_review", {
      action: "dismissed",
      review: { ...reviews[0], state: "dismissed", user: { id: 77 } },
      pull_request: { number: 4 },
      ...repoPayload(project),
    });
    const row = await first<{ review_rounds: number }>(env.DB, "SELECT review_rounds FROM pull_requests WHERE project_id = ? AND number = 4", project.id);
    expect(row?.review_rounds).toBe(2);
    const stored = await all(
      env.DB,
      "SELECT review_id, state, reviewer_github_id, submitted_at FROM pr_reviews WHERE project_id = ? AND pr_number = 4 ORDER BY review_id",
      project.id,
    );
    expect(stored).toEqual([
      { review_id: 901, state: "dismissed", reviewer_github_id: 77, submitted_at: "2026-10-07T01:00:00Z" },
      { review_id: 902, state: "approved", reviewer_github_id: 77, submitted_at: "2026-10-07T02:00:00Z" },
      { review_id: 903, state: "changes_requested", reviewer_github_id: 77, submitted_at: "2026-10-07T03:00:00Z" },
    ]);
    expect(await dumpDatabase(env)).not.toContain("秘密");
  });
});

describe("installation", () => {
  it("records the installation but waits for the user to choose repositories", async () => {
    const { env, jobs } = testEnv();
    await deliver(env, jobs, "installation", {
      action: "created",
      installation: { id: 88, account: { login: "acme", type: "Organization" } },
      repositories: [{ id: 424242, full_name: "Acme/Web", private: true }],
    });
    expect(await first(env.DB, "SELECT account_login FROM installations WHERE id = 88")).toEqual({ account_login: "acme" });
    expect(await first(env.DB, "SELECT id FROM projects WHERE github_repo_id = 424242")).toBeNull();
    expect(jobs.filter((j) => j.type === "backfill")).toEqual([]);
  });
});
