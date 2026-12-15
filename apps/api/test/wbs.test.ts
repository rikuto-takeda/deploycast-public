import { afterEach, describe, expect, it, vi } from "vitest";
import { all, first, run } from "../src/db.ts";
import { linkBranch, linkCommits, linkingEnabled } from "../src/estimate/link.ts";
import { buildWbs, estimatesEnabled, maybeStartWbs, scheduleWbsUpdate, updateWbs } from "../src/estimate/wbs.ts";
import { handleJob } from "../src/queue/consumer.ts";
import { decrypt } from "../src/lib/crypto.ts";
import { seedProject, signedWebhook, testEnv, testPrivateKeyPem } from "./helpers.ts";

afterEach(() => vi.restoreAllMocks());

const NOW = "2026-10-08T00:00:00.000Z";
const REQ = ["# 要件定義", "## 機能", ...Array.from({ length: 20 }, (_, i) => `- ユーザーは画面${i}で操作できる`), "## 受け入れ条件", "- 動く"].join("\n");

const feature = (name: string, tokensOut: number) => ({
  name,
  description: `${name}を作る`,
  domain: "ui",
  fp: { ei: 1, eo: 1, eq: 1, ilf: 1, eif: 0, complexity: "average" },
  story_points: 3,
  bottomup: { minutes: 60, tokens_in: 100_000, tokens_out: tokensOut },
});

interface Calls {
  openai: Record<string, unknown>[];
  jev: Record<string, unknown>[];
  github: string[];
}

/** GitHub・OpenAI・Jev を真似る */
function fakeApis(opts: { tree: { path: string; size: number }[]; files: Record<string, string>; aiOutput?: unknown; compare?: unknown; jevChoice?: string; head?: string }): Calls {
  const calls: Calls = { openai: [], jev: [], github: [] };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("/access_tokens")) return Response.json({ token: "ghs_x", expires_at: "2099-01-01T00:00:00Z" });
    if (url === "https://api.openai.com/v1/responses") {
      calls.openai.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return Response.json({
        model: "gpt-6.1-sol-20260929",
        output_text: JSON.stringify(opts.aiOutput),
        usage: { input_tokens: 9000, output_tokens: 800, input_tokens_details: { cached_tokens: 0, cache_write_tokens: 8000 } },
      });
    }
    if (url === "https://api.typesafe.ai/v1/systemone") {
      const body = JSON.parse(String(init?.body)) as { questions: { feature: { criteria: Record<string, string> } } };
      calls.jev.push(body as unknown as Record<string, unknown>);
      const keys = Object.keys(body.questions.feature.criteria);
      return Response.json({
        model: "jev-1.13.0",
        answers: { feature: { choice: opts.jevChoice ?? keys[0], confidence: 0.9 }, finishing: { noul: 0.8 } },
        usage: { input_tokens: 500, output_tokens: 3 },
      });
    }
    calls.github.push(url);
    if (/\/repos\/[^/]+\/[^/]+$/.test(url)) return Response.json({ default_branch: "main", created_at: "2025-01-01T00:00:00Z", language: "TypeScript" });
    if (url.endsWith("/commits/main")) return Response.json({ sha: opts.head ?? "head1", commit: { committer: { date: "2026-10-07T23:00:00Z" } } });
    if (url.includes("/git/trees/")) return Response.json({ tree: opts.tree.map((t) => ({ ...t, type: "blob" })) });
    if (url.includes("/contents/")) {
      const path = decodeURIComponent(new URL(url).pathname.split("/contents/")[1] ?? "");
      return new Response(opts.files[path] ?? "", { status: opts.files[path] === undefined ? 404 : 200 });
    }
    if (url.includes("/compare/")) return Response.json(opts.compare ?? { files: [] });
    if (/\/commits\/[0-9a-f]+$/.test(url)) return Response.json({ commit: { message: "ログイン画面を仕上げた", committer: { date: NOW } }, files: [{ filename: "src/login.ts" }] });
    return new Response("not found", { status: 404 });
  });
  return calls;
}

async function setup() {
  const { env: base, jobs } = testEnv();
  const env = { ...base, GITHUB_APP_PRIVATE_KEY: await testPrivateKeyPem(), OPENAI_API_KEY: "sk-test", TYPESAFE_API_KEY: "ts-test", ESTIMATES: "on" };
  const project = await seedProject(env);
  return { env, jobs, project };
}

describe("building the feature list from requirement documents", () => {
  it("starts only once, on the first session, and reads the requirements once", async () => {
    const { env, jobs, project } = await setup();
    const calls = fakeApis({
      tree: [
        { path: "docs/requirements.md", size: 5000 },
        { path: "src/index.ts", size: 9000 },
        { path: "CHANGELOG.md", size: 3000 },
      ],
      files: { "docs/requirements.md": REQ },
      aiOutput: { features: [feature("ログイン", 50_000), feature("検索", 80_000)] },
    });
    expect(await maybeStartWbs(env, project.id, NOW)).toBe(true);
    expect(await maybeStartWbs(env, project.id, NOW)).toBe(false); // 二重に積まない
    const job = jobs.find((j) => j.type === "wbs_build");
    if (job?.type !== "wbs_build") throw new Error("no job");
    await buildWbs(env, project.id, job.versionId, NOW);

    // AI は1回だけ。読ませたのは要件定義書だけで、ソースコードや CHANGELOG は読んでいない
    expect(calls.openai).toHaveLength(1);
    expect(calls.github.some((u) => u.includes("/contents/src"))).toBe(false);
    expect(JSON.stringify(calls.openai[0])).toContain("docs/requirements.md");

    const features = await all<{ name_enc: string; bottomup_tokens_out: number }>(env.DB, "SELECT name_enc, bottomup_tokens_out FROM wbs_features WHERE project_id = ? ORDER BY ordinal", project.id);
    expect(await Promise.all(features.map((f) => decrypt(env.ENCRYPTION_KEY, f.name_enc)))).toEqual(["ログイン", "検索"]);
    expect(features[0]?.name_enc).not.toContain("ログイン"); // 暗号化して保存
    const v = await first<{ status: string; model_id: string; docs_count: number }>(env.DB, "SELECT status, model_id, docs_count FROM wbs_versions WHERE id = ?", job.versionId);
    expect(v).toEqual({ status: "ok", model_id: "gpt-6.1-sol-20260929", docs_count: 1 });
    const usage = await first<{ purpose: string; cache_write_tokens: number; wbs_version_id: string }>(env.DB, "SELECT purpose, cache_write_tokens, wbs_version_id FROM llm_usage WHERE project_id = ?", project.id);
    expect(usage).toEqual({ purpose: "wbs", cache_write_tokens: 8000, wbs_version_id: job.versionId });
    // 研究用：文字数・その版のコミットの日時・リポジトリの情報・見積もりの工数
    expect(await first(env.DB, "SELECT docs_chars, source_committed_at FROM wbs_versions WHERE id = ?", job.versionId)).toEqual({ docs_chars: [...REQ].length, source_committed_at: "2026-10-07T23:00:00Z" });
    expect(await first(env.DB, "SELECT default_branch, repo_created_at, primary_language FROM projects WHERE id = ?", project.id)).toEqual({
      default_branch: "main",
      repo_created_at: "2025-01-01T00:00:00Z",
      primary_language: "TypeScript",
    });
    expect((await first<{ est_minutes: number | null }>(env.DB, "SELECT e.est_minutes FROM feature_estimates e JOIN wbs_features f ON f.id = e.feature_id WHERE f.project_id = ? LIMIT 1", project.id))?.est_minutes).not.toBeNull();
  });

  it("does not call AI when no requirement-like document is found", async () => {
    const { env, jobs, project } = await setup();
    const calls = fakeApis({ tree: [{ path: "src/index.ts", size: 9000 }], files: {} });
    await maybeStartWbs(env, project.id, NOW);
    const job = jobs.find((j) => j.type === "wbs_build");
    if (job?.type !== "wbs_build") throw new Error("no job");
    await buildWbs(env, project.id, job.versionId, NOW);
    expect(calls.openai).toHaveLength(0);
    expect((await first<{ status: string }>(env.DB, "SELECT status FROM wbs_versions WHERE id = ?", job.versionId))?.status).toBe("skipped");
  });

  it("searches again when no document was found, and calls AI only once one appears", async () => {
    const { env, jobs, project } = await setup();
    const later = (min: number) => new Date(Date.parse(NOW) + min * 60_000).toISOString();
    const runBuild = async (at: string) => {
      const job = jobs.filter((j) => j.type === "wbs_build").at(-1);
      if (job?.type !== "wbs_build") throw new Error("no job");
      await buildWbs(env, project.id, job.versionId, at);
      return job.versionId;
    };
    // 1回目：文書がない
    let calls = fakeApis({ tree: [{ path: "src/index.ts", size: 9000 }], files: {} });
    expect(await maybeStartWbs(env, project.id, NOW)).toBe(true);
    await runBuild(NOW);
    vi.restoreAllMocks();

    // 10分たたないうちのセッションでは探さない。たてば探す
    expect(await maybeStartWbs(env, project.id, later(5))).toBe(false);
    calls = fakeApis({ tree: [{ path: "src/index.ts", size: 9000 }], files: {} });
    expect(await maybeStartWbs(env, project.id, later(11))).toBe(true);
    const sameHead = await runBuild(later(11));
    // 同じコミットなら、ツリーを読まずに終わり、記録も増やさない
    expect(calls.github.some((u) => u.includes("/git/trees/"))).toBe(false);
    expect(await first(env.DB, "SELECT id FROM wbs_versions WHERE id = ?", sameHead)).toBeNull();
    expect(await all(env.DB, "SELECT status FROM wbs_versions WHERE project_id = ?", project.id)).toEqual([{ status: "skipped" }]);
    // 探し直した日時は残すので、そこから10分は探さない
    expect(await maybeStartWbs(env, project.id, later(15))).toBe(false);
    expect(await first(env.DB, "SELECT searched_at FROM wbs_versions WHERE project_id = ?", project.id)).toEqual({ searched_at: later(11) });
    vi.restoreAllMocks();

    // 既定のブランチに要件定義書が push された：すぐ探し、見つかったので AI を呼ぶ
    calls = fakeApis({
      tree: [{ path: "docs/要件定義書.md", size: 5000 }],
      files: { "docs/要件定義書.md": REQ },
      aiOutput: { features: [feature("ログイン", 50_000)] },
      head: "head2",
    });
    const before = jobs.length;
    const res = await signedWebhook(env, "push", {
      ref: "refs/heads/main",
      after: "b".repeat(40),
      commits: [{ id: "b".repeat(40), message: "docs: 要件定義書" }],
      repository: { id: project.githubRepoId, full_name: project.fullName, private: true, default_branch: "main" },
      installation: { id: 77 },
    });
    expect(res.status).toBe(200);
    for (const job of jobs.slice(before).filter((j) => j.type !== "wbs_build")) await handleJob(job, env);
    await runBuild(later(12));
    expect(calls.openai).toHaveLength(1);
    expect(await all(env.DB, "SELECT status FROM wbs_versions WHERE project_id = ? ORDER BY created_at", project.id)).toEqual([{ status: "skipped" }, { status: "ok" }]);
    // 一覧ができたら、もう最初から作り直さない
    expect(await maybeStartWbs(env, project.id, later(60), "push")).toBe(false);
  });

  it("does not start on a push before any session arrives", async () => {
    const { env, project } = await setup();
    expect(await maybeStartWbs(env, project.id, NOW, "push")).toBe(false);
  });

  it("skips quietly when estimates are turned off", async () => {
    const { env: on, jobs, project } = await setup();
    const env = { ...on, ESTIMATES: "off" };
    const calls = fakeApis({ tree: [], files: {} });
    await maybeStartWbs(env, project.id, NOW);
    const job = jobs.find((j) => j.type === "wbs_build");
    if (job?.type !== "wbs_build") throw new Error("no job");
    await buildWbs(env, project.id, job.versionId, NOW);
    expect(calls.openai).toHaveLength(0);
    expect(calls.github).toHaveLength(0);
  });
});

describe("reading only the diff when requirements change", () => {
  async function built() {
    const ctx = await setup();
    fakeApis({ tree: [{ path: "docs/requirements.md", size: 5000 }], files: { "docs/requirements.md": REQ }, aiOutput: { features: [feature("ログイン", 50_000)] } });
    await maybeStartWbs(ctx.env, ctx.project.id, NOW);
    const job = ctx.jobs.find((j) => j.type === "wbs_build");
    if (job?.type !== "wbs_build") throw new Error("no job");
    await buildWbs(ctx.env, ctx.project.id, job.versionId, NOW);
    vi.restoreAllMocks();
    return ctx;
  }

  it("waits for the last push and sends only the changed lines", async () => {
    const { env, jobs, project } = await built();
    await scheduleWbsUpdate(env, project.id, "head2", "2026-10-08T01:00:00.000Z");
    await scheduleWbsUpdate(env, project.id, "head3", "2026-10-08T01:20:00.000Z");
    const calls = fakeApis({
      tree: [],
      files: {},
      compare: {
        files: [
          { filename: "docs/requirements.md", status: "modified", patch: "@@ -3 +3 @@\n+- 決済ができる" },
          { filename: "src/pay.ts", status: "added", patch: "@@ code" },
        ],
      },
      aiOutput: { added: [feature("決済", 70_000)], changed: [], removed: [] },
    });
    // 最初の push の仕事は、あとに push があったので何もしない
    await updateWbs(env, project.id, "2026-10-08T01:00:00.000Z", NOW);
    expect(calls.openai).toHaveLength(0);
    await updateWbs(env, project.id, "2026-10-08T01:20:00.000Z", NOW);
    expect(calls.openai).toHaveLength(1);
    const sent = JSON.stringify(calls.openai[0]);
    expect(sent).toContain("決済ができる");
    expect(sent).not.toContain("画面19で操作できる"); // 変わっていない部分は送らない
    expect(sent).not.toContain("@@ code"); // ソースコードの差分も送らない
    expect(jobs.filter((j) => j.type === "wbs_update")).toHaveLength(2);
    const names = await all<{ name_enc: string }>(env.DB, "SELECT name_enc FROM wbs_features WHERE project_id = ? ORDER BY ordinal", project.id);
    expect(await Promise.all(names.map((n) => decrypt(env.ENCRYPTION_KEY, n.name_enc)))).toEqual(["ログイン", "決済"]);
    // どの機能が足されたかと、差分の読み込みの利用料を、その版に結びつけて残す（文章は残さない）
    const v = await first<{ id: string; docs_chars: number }>(env.DB, "SELECT id, docs_chars FROM wbs_versions WHERE project_id = ? AND kind = 'update' AND status = 'ok'", project.id);
    expect(v?.docs_chars).toBeGreaterThan(0);
    expect(await all(env.DB, "SELECT change FROM wbs_version_changes WHERE wbs_version_id = ?", v?.id)).toEqual([{ change: "added" }]);
    expect(await all(env.DB, "SELECT purpose FROM llm_usage WHERE wbs_version_id = ?", v?.id)).toEqual([{ purpose: "wbs_update" }]);
  });

  it("keeps the first unadjusted FP, its breakdown and SP when a changed document rewrites a feature's estimate", async () => {
    const { env, project } = await built();
    const before = await first<{ id: string }>(env.DB, "SELECT id FROM wbs_features WHERE project_id = ?", project.id);
    if (before === null) throw new Error("no feature");
    await scheduleWbsUpdate(env, project.id, "head2", "2026-10-08T01:00:00.000Z");
    fakeApis({
      tree: [],
      files: {},
      compare: { files: [{ filename: "docs/requirements.md", status: "modified", patch: "@@ -3 +3 @@\n+- 二要素認証でログインできる" }] },
      aiOutput: { added: [], changed: [{ ...feature("ログイン", 90_000), id: before.id, fp: { ei: 3, eo: 1, eq: 1, ilf: 2, eif: 0, complexity: "high" }, story_points: 8 }], removed: [] },
    });
    await updateWbs(env, project.id, "2026-10-08T01:00:00.000Z", "2026-10-08T02:00:00.000Z");
    // 今の値は書き換わる
    expect(await first(env.DB, "SELECT fp_ei, fp_complexity, story_points FROM wbs_features WHERE id = ?", before.id)).toEqual({ fp_ei: 3, fp_complexity: "high", story_points: 8 });
    // 最初に出した値（内訳・調整前 FP・SP）も、書き換えたあとの値も、履歴に残る
    expect(
      await all(env.DB, "SELECT recorded_at, source, fp_ei, fp_eo, fp_eq, fp_ilf, fp_eif, fp_complexity, fp, story_points FROM wbs_feature_sizes WHERE feature_id = ? ORDER BY recorded_at", before.id),
    ).toEqual([
      { recorded_at: NOW, source: "estimated", fp_ei: 1, fp_eo: 1, fp_eq: 1, fp_ilf: 1, fp_eif: 0, fp_complexity: "average", fp: 23, story_points: 3 },
      { recorded_at: "2026-10-08T02:00:00.000Z", source: "estimated", fp_ei: 3, fp_eo: 1, fp_eq: 1, fp_ilf: 2, fp_eif: 0, fp_complexity: "high", fp: 61, story_points: 8 },
    ]);
  });

  it("does not read anything when requirement documents did not change, but records why", async () => {
    const { env, project } = await built();
    await scheduleWbsUpdate(env, project.id, "head2", "2026-10-08T01:00:00.000Z");
    const calls = fakeApis({ tree: [], files: {}, compare: { files: [{ filename: "src/app.ts", status: "modified", patch: "@@" }] } });
    await updateWbs(env, project.id, "2026-10-08T01:00:00.000Z", NOW);
    expect(calls.openai).toHaveLength(0);
    expect(await all(env.DB, "SELECT head_sha, outcome, files_changed, doc_changes, new_doc_candidates, new_docs FROM wbs_update_checks WHERE project_id = ?", project.id)).toEqual([
      { head_sha: "head2", outcome: "no_doc_changes", files_changed: 1, doc_changes: 0, new_doc_candidates: 0, new_docs: 0 },
    ]);
  });

  it("picks up a new spec added deep in the tree by the same bar as the first build, and skips thin notes", async () => {
    const { env, project } = await built();
    await scheduleWbsUpdate(env, project.id, "head2", "2026-10-08T01:00:00.000Z");
    const meetings = ["# 会議の機能", "## 画面", ...Array.from({ length: 15 }, (_, i) => `- ユーザーは会議${i}に参加できる`), "## 受け入れ条件", "- 議事録が残る"].join("\n");
    const calls = fakeApis({
      tree: [],
      files: { "aimatch_spec_pack/docs/features/project-meetings.md": meetings, "docs/memo.md": "# メモ\n\nあとで見る。".repeat(30) },
      compare: {
        files: [
          { filename: "aimatch_spec_pack/docs/features/project-meetings.md", status: "added", patch: "@@ -0,0 +1 @@\n+- ユーザーは会議に参加できる" },
          { filename: "docs/memo.md", status: "added", patch: "@@ -0,0 +1 @@\n+あとで見る" },
          { filename: "src/meeting.ts", status: "added", patch: "@@ code" },
        ],
      },
      aiOutput: { added: [feature("会議", 40_000)], changed: [], removed: [] },
    });
    await updateWbs(env, project.id, "2026-10-08T01:00:00.000Z", NOW);
    expect(calls.openai).toHaveLength(1);
    const sent = JSON.stringify(calls.openai[0]);
    expect(sent).toContain("会議に参加できる");
    expect(sent).not.toContain("あとで見る");
    const names = await all<{ name_enc: string }>(env.DB, "SELECT name_enc FROM wbs_features WHERE project_id = ? ORDER BY ordinal", project.id);
    expect(await Promise.all(names.map((n) => decrypt(env.ENCRYPTION_KEY, n.name_enc)))).toEqual(["ログイン", "会議"]);
    const check = await first<Record<string, unknown>>(env.DB, "SELECT outcome, files_changed, doc_changes, new_doc_candidates, new_docs, wbs_version_id FROM wbs_update_checks WHERE project_id = ?", project.id);
    expect(check).toMatchObject({ outcome: "updated", files_changed: 3, doc_changes: 1, new_doc_candidates: 2, new_docs: 1 });
    expect(check?.["wbs_version_id"]).not.toBeNull();
    // パスは残さない
    expect(JSON.stringify(await all(env.DB, "SELECT * FROM wbs_update_checks"))).not.toContain("project-meetings");
  });

  it("records when the AI budget stopped the update", async () => {
    const { env, project } = await built();
    await scheduleWbsUpdate(env, project.id, "head2", "2026-10-08T01:00:00.000Z");
    const calls = fakeApis({ tree: [], files: {}, compare: { files: [] } });
    await updateWbs({ ...env, AI_MONTHLY_CAP_USD_PER_REPO: "0.000001" }, project.id, "2026-10-08T01:00:00.000Z", NOW);
    expect(calls.github).toHaveLength(0);
    expect(await first(env.DB, "SELECT outcome FROM wbs_update_checks WHERE project_id = ?", project.id)).toEqual({ outcome: "over_budget" });
  });
});

describe("linking work to features", () => {
  it("links commits with a finishing score, and branches, without storing messages", async () => {
    const { env, project } = await setup();
    await run(
      env.DB,
      `INSERT INTO wbs_versions (id, project_id, created_at, docs_count, docs_bytes, open_issues_count, model_id, prompt_version, status) VALUES ('v', ?, ?, 1, 1, 0, 'm', 'p', 'ok')`,
      project.id,
      NOW,
    );
    const { encrypt } = await import("../src/lib/crypto.ts");
    await run(env.DB, "INSERT INTO wbs_features (id, wbs_version_id, project_id, ordinal, name_enc) VALUES ('f1', 'v', ?, 1, ?)", project.id, await encrypt(env.ENCRYPTION_KEY, "ログイン"));
    const calls = fakeApis({ tree: [], files: {} });
    await linkCommits(env, project.id, ["abc123"], NOW);
    await linkCommits(env, project.id, ["abc123"], NOW); // 二度目は呼ばない
    await linkBranch(env, project.id, "feature/login", NOW);
    expect(calls.jev).toHaveLength(2);
    const c = await first<Record<string, unknown>>(env.DB, "SELECT * FROM commit_feature_links WHERE sha = 'abc123'");
    expect(c).toMatchObject({ feature_id: "f1", finishing: 0.8, model_id: "jev-1.13.0" });
    expect(JSON.stringify(c)).not.toContain("仕上げた"); // メッセージは保存しない
    expect((await first<{ feature_id: string }>(env.DB, "SELECT feature_id FROM branch_feature_links WHERE branch = 'feature/login'"))?.feature_id).toBe("f1");
  });
});

describe("splitting a commit across features (ADR 0030 §2)", () => {
  it("asks per file, keeps lines per feature without paths, and relinks old links", async () => {
    const { env, jobs, project } = await setup();
    await run(
      env.DB,
      `INSERT INTO wbs_versions (id, project_id, created_at, docs_count, docs_bytes, open_issues_count, model_id, prompt_version, status) VALUES ('vsplit', ?, ?, 1, 1, 0, 'm', 'p', 'ok')`,
      project.id,
      NOW,
    );
    const { encrypt } = await import("../src/lib/crypto.ts");
    for (const [id, i, name] of [["sf1", 1, "ログイン"], ["sf2", 2, "決済"]] as const) {
      await run(env.DB, "INSERT INTO wbs_features (id, wbs_version_id, project_id, ordinal, name_enc) VALUES (?, 'vsplit', ?, ?, ?)", id, project.id, i, await encrypt(env.ENCRYPTION_KEY, name));
    }
    const asked: string[][] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes("/access_tokens")) return Response.json({ token: "ghs_x" });
      if (url === "https://api.typesafe.ai/v1/systemone") {
        const q = (JSON.parse(String(init?.body)) as { questions: Record<string, { instructions: string }> }).questions;
        asked.push(Object.keys(q).filter((k) => k.startsWith("file_")).map((k) => q[k]?.instructions.match(/「(.+)」/)?.[1] ?? ""));
        return Response.json({
          model: "jev-1.13.0",
          answers: { feature: { choice: "none", confidence: 0.6 }, finishing: { noul: 0.2 }, file_0: { choice: "sf1" }, file_1: { choice: "sf2" }, file_2: { choice: "none" } },
          usage: { input_tokens: 900 },
        });
      }
      if (/\/commits\/[0-9a-f]+$/.test(url)) {
        return Response.json({
          commit: { message: "ログインと決済を作る", committer: { date: NOW } },
          files: [
            { filename: "package-lock.json", additions: 5000, deletions: 0 },
            { filename: "src/lib/db.ts", additions: 20, deletions: 0 },
            { filename: "src/login.ts", additions: 100, deletions: 0 },
            { filename: "src/pay.ts", additions: 40, deletions: 10 },
          ],
        });
      }
      return new Response("not found", { status: 404 });
    });
    await linkCommits(env, project.id, ["def456"], NOW);
    // ロックファイルは聞かない。行数の多いものから
    expect(asked).toEqual([["src/login.ts", "src/pay.ts", "src/lib/db.ts"]]);
    expect(await first(env.DB, "SELECT feature_id, split_version FROM commit_feature_links WHERE sha = 'def456'")).toEqual({ feature_id: "sf1", split_version: "jev-split-1" });
    expect(await all(env.DB, "SELECT feature_id, lines, files FROM commit_feature_lines WHERE sha = 'def456' ORDER BY lines DESC")).toEqual([
      { feature_id: "sf1", lines: 100, files: 1 },
      { feature_id: "sf2", lines: 50, files: 1 },
      { feature_id: null, lines: 20, files: 1 },
    ]);
    // 古い対応づけ（版なし）だけをやり直す
    await run(env.DB, "INSERT INTO commit_feature_links (project_id, sha, feature_id, model_id, linked_at) VALUES (?, 'old1', 'sf1', 'm', ?)", project.id, NOW);
    const { queueRelinkCommits } = await import("../src/estimate/wbs.ts");
    jobs.length = 0;
    await queueRelinkCommits(env, project.id);
    expect(jobs).toEqual([{ type: "link_commits", projectId: project.id, shas: ["old1"] }]);
  });

  it("links every commit of a large push in jobs of 50, and picks up commits that were never linked every day", async () => {
    const { env, jobs, project } = await setup();
    await run(
      env.DB,
      `INSERT INTO wbs_versions (id, project_id, created_at, docs_count, docs_bytes, open_issues_count, model_id, prompt_version, status) VALUES ('vbig', ?, ?, 1, 1, 0, 'm', 'p', 'ok')`,
      project.id,
      NOW,
    );
    await run(env.DB, "INSERT INTO wbs_features (id, wbs_version_id, project_id, ordinal, name_enc) VALUES ('bf1', 'vbig', ?, 1, 'x')", project.id);
    const shas = Array.from({ length: 120 }, (_, i) => i.toString(16).padStart(40, "0"));
    const res = await signedWebhook(env, "push", {
      ref: "refs/heads/work",
      commits: shas.map((id) => ({ id, message: "wip" })),
      repository: { id: project.githubRepoId, full_name: project.fullName, private: true },
      installation: { id: 77 },
    });
    expect(res.status).toBe(200);
    const queued = jobs.slice();
    jobs.length = 0;
    for (const j of queued) await handleJob(j, env);
    const linkJobs = jobs.filter((j): j is Extract<typeof j, { type: "link_commits" }> => j.type === "link_commits");
    expect(linkJobs.map((j) => j.shas.length)).toEqual([50, 50, 20]);
    expect(linkJobs.flatMap((j) => j.shas)).toEqual(shas);

    // 対応づけが取りこぼされたコミットは、毎日の見直しで拾う（対応づけ済みのものは拾わない）
    await run(env.DB, "INSERT INTO commit_feature_links (project_id, sha, feature_id, model_id, linked_at, split_version) VALUES (?, ?, 'bf1', 'm', ?, 'jev-split-1')", project.id, shas[0], NOW);
    const { queueRelinkCommits } = await import("../src/estimate/wbs.ts");
    jobs.length = 0;
    await queueRelinkCommits(env, project.id);
    const relinked = jobs.flatMap((j) => (j.type === "link_commits" ? j.shas : []));
    expect(relinked).toHaveLength(119);
    expect(relinked).not.toContain(shas[0]);
  });
});

describe("missing AI keys", () => {
  it("treats a key that is not configured at all as off (no call with an empty bearer token)", () => {
    const { env } = testEnv();
    const unset = { ...env, OPENAI_API_KEY: undefined, TYPESAFE_API_KEY: undefined } as unknown as Env;
    expect(estimatesEnabled(unset)).toBe(false);
    expect(linkingEnabled(unset)).toBe(false);
    expect(estimatesEnabled({ ...env, OPENAI_API_KEY: "sk-test" })).toBe(true);
  });
});

describe("AI budget", () => {
  it("stops reading requirements when this month's cap for the repository is used up", async () => {
    const { env: base, jobs, project } = await setup();
    const env = { ...base, AI_MONTHLY_CAP_USD_PER_REPO: "1" };
    await run(
      env.DB,
      "INSERT INTO llm_usage (project_id, purpose, model_id, input_tokens, output_tokens, cost_micro, created_at) VALUES (?, 'wbs', 'm', 1, 1, 1500000, ?)",
      project.id,
      NOW,
    );
    const calls = fakeApis({ tree: [{ path: "docs/requirements.md", size: 5000 }], files: { "docs/requirements.md": REQ }, aiOutput: { features: [] } });
    await maybeStartWbs(env, project.id, NOW);
    const job = jobs.find((j) => j.type === "wbs_build");
    if (job?.type !== "wbs_build") throw new Error("no job");
    await buildWbs(env, project.id, job.versionId, NOW);
    expect(calls.openai).toHaveLength(0);
    expect((await first<{ error_kind: string }>(env.DB, "SELECT error_kind FROM wbs_versions WHERE id = ?", job.versionId))?.error_kind).toBe("budget");
  });
});
