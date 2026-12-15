import { afterEach, describe, expect, it, vi } from "vitest";
import { all, first, run } from "../src/db.ts";
import { recordForecast } from "../src/domain/forecasts.ts";
import { codeLines, commitLangLines, dominantLanguage, fpFactors, measureProjectSize, treeLangBytes, type ResearchProjectSize, type SizeLanguage } from "../src/estimate/project-size.ts";
import { loadResearchData } from "../src/estimate/research-data.ts";
import { ResearchPage } from "../src/views/admin-pages.tsx";
import { seedProject, testEnv, testPrivateKeyPem } from "./helpers.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

type TestEnv = ReturnType<typeof testEnv>["env"];

async function seed(env: TestEnv, k: string, fullName = `me/size-${k}`) {
  const p = await seedProject(env, fullName);
  await run(env.DB, "INSERT INTO wbs_versions (id, project_id, created_at, docs_count, docs_bytes, open_issues_count, model_id, prompt_version, status) VALUES (?, ?, '2026-09-01', 1, 1, 0, 'm', 'p', 'ok')", `v${k}`, p.id);
  // FP：低い EI 2つ（6）と、低い EI 3つ（9）
  await run(
    env.DB,
    `INSERT INTO wbs_features (id, wbs_version_id, project_id, ordinal, name_enc, fp_ei, fp_complexity, user_state, user_state_at)
     VALUES (?, ?, ?, 1, 'x', 2, 'low', 'done', '2026-10-01T00:00:00Z'), (?, ?, ?, 2, 'x', 3, 'low', 'done', '2026-10-03T00:00:00Z')`,
    `a${k}`,
    `v${k}`,
    p.id,
    `b${k}`,
    `v${k}`,
    p.id,
  );
  // 最後の作業：10月5日のコミット
  await run(env.DB, "INSERT INTO commit_refs (project_id, sha, pushed_at, committed_at) VALUES (?, ?, '2026-10-05T03:00:00Z', '2026-10-05T03:00:00Z')", p.id, `c${k}`);
  return p;
}

const sizeRow = (env: TestEnv, id: string) =>
  first<Record<string, unknown>>(env.DB, "SELECT completed_at, last_work_on, finalized_at, features, fp, fp_missing, measure_status FROM project_sizes WHERE project_id = ?", id);

describe("project end (ADR 0029)", () => {
  it("records completion, and finalizes after 30 quiet days, then queues the measurement", async () => {
    const { env, jobs } = testEnv();
    const p = await seed(env, "1");

    // 全機能が完了。最後の作業（10月5日）から30日たっていないので、まだ確定しない
    await recordForecast(env, p.id, "2026-10-20", "2026-10-20T00:00:00.000Z");
    expect(await sizeRow(env, p.id)).toEqual({
      completed_at: "2026-10-03T00:00:00Z",
      last_work_on: "2026-10-05",
      finalized_at: null,
      features: 2,
      fp: 15,
      fp_missing: 0,
      measure_status: null,
    });

    // 10月5日（日本時間）の終わりから30日：11月4日 15:00（UTC）を過ぎたら確定し、GitHub から測る仕事を積む
    await recordForecast(env, p.id, "2026-11-04", "2026-11-04T14:00:00.000Z");
    expect((await sizeRow(env, p.id))?.["finalized_at"]).toBeNull();
    expect(jobs.filter((j) => j.type === "measure_size")).toEqual([]);
    await recordForecast(env, p.id, "2026-11-05", "2026-11-05T00:00:00.000Z");
    expect(await sizeRow(env, p.id)).toMatchObject({ finalized_at: "2026-11-05T00:00:00.000Z", measure_status: "pending" });
    expect(jobs.filter((j) => j.type === "measure_size")).toEqual([{ type: "measure_size", projectId: p.id }]);

    // 確定したら、作業が戻ってきても変えない
    await run(env.DB, "UPDATE wbs_features SET user_state = 'doing', user_state_at = '2026-11-06T00:00:00Z' WHERE id = 'a1'");
    await recordForecast(env, p.id, "2026-11-06", "2026-11-06T01:00:00.000Z");
    expect((await sizeRow(env, p.id))?.["finalized_at"]).toBe("2026-11-05T00:00:00.000Z");
  });

  it("cancels the completion when work comes back before it is finalized", async () => {
    const { env } = testEnv();
    const p = await seed(env, "2");
    await recordForecast(env, p.id, "2026-10-20", "2026-10-20T00:00:00.000Z");
    expect(await sizeRow(env, p.id)).not.toBeNull();
    await run(env.DB, "UPDATE wbs_features SET user_state = 'doing', user_state_at = '2026-10-21T00:00:00Z' WHERE id = 'b2'");
    await recordForecast(env, p.id, "2026-10-21", "2026-10-21T01:00:00.000Z");
    expect(await sizeRow(env, p.id)).toBeNull();
  });
});

describe("measuring the final product on GitHub (ADR 0029)", () => {
  it("sums lines per language from commits (skipping merges) and bytes from the last tree, without reading code or keeping paths", async () => {
    const { env: base, jobs } = testEnv();
    const env = { ...base, GITHUB_APP_PRIVATE_KEY: await testPrivateKeyPem() };
    const p = await seed(env, "3", "me/final");
    await run(env.DB, "UPDATE projects SET default_branch = 'main' WHERE id = ?", p.id);
    await run(
      env.DB,
      "INSERT INTO project_sizes (project_id, completed_at, finalized_at, features, fp, fp_missing, measure_status, recorded_at) VALUES (?, '2026-10-03', '2026-11-05', 2, 15, 0, 'pending', '2026-11-05')",
      p.id,
    );
    const calls: string[] = [];
    const detail: Record<string, { filename: string; additions: number; deletions: number }[]> = {
      s1: [
        { filename: "src/app.ts", additions: 100, deletions: 0 },
        { filename: "src/app.test.ts", additions: 40, deletions: 0 },
        { filename: "README.md", additions: 10, deletions: 0 },
        { filename: "pnpm-lock.yaml", additions: 5000, deletions: 0 },
      ],
      s2: [{ filename: "src/app.ts", additions: 30, deletions: 10 }],
    };
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input instanceof Request ? input.url : input);
      calls.push(url);
      if (url.includes("/access_tokens")) return Response.json({ token: "ghs_x" });
      if (url.includes("/repos/me/final/commits?sha=main")) {
        return Response.json([
          { sha: "m1", parents: [{ sha: "s2" }, { sha: "x" }] }, // マージコミットは飛ばす
          { sha: "s2", parents: [{ sha: "s1" }] },
          { sha: "s1", parents: [] },
        ]);
      }
      if (url.includes("/repos/me/final/git/trees/m1")) {
        return Response.json({
          truncated: false,
          tree: [
            { path: "src", type: "tree" },
            { path: "src/app.ts", type: "blob", size: 3000 },
            { path: "src/app.test.ts", type: "blob", size: 1000 },
            { path: "README.md", type: "blob", size: 200 },
          ],
        });
      }
      const m = /\/repos\/me\/final\/commits\/(\w+)\?/.exec(url);
      if (m !== null) return Response.json({ sha: m[1], files: detail[m[1] ?? ""] ?? [] });
      return new Response("not found", { status: 404 });
    });

    // 1回目：一覧とファイル一覧。2回目：コミットを測って終わる
    await measureProjectSize(env, p.id, "2026-11-05T01:00:00.000Z");
    expect(jobs.filter((j) => j.type === "measure_size")).toHaveLength(1);
    await measureProjectSize(env, p.id, "2026-11-05T01:05:00.000Z");
    // 同じ仕事がもう一度来ても、二重に数えない
    await measureProjectSize(env, p.id, "2026-11-05T01:06:00.000Z");

    expect(await first(env.DB, "SELECT measure_status, head_sha, branch, commits_total, commits_measured, merges_skipped, measured_at FROM project_sizes WHERE project_id = ?", p.id)).toEqual({
      measure_status: "done",
      head_sha: "m1",
      branch: "main",
      commits_total: 2,
      commits_measured: 2,
      merges_skipped: 1,
      measured_at: "2026-11-05T01:05:00.000Z",
    });
    const langs = await all<Record<string, unknown>>(
      env.DB,
      "SELECT language, lines_added, lines_deleted, test_lines_added, files, bytes, test_files, test_bytes FROM project_size_languages WHERE project_id = ? ORDER BY language",
      p.id,
    );
    expect(langs).toEqual([
      { language: "markdown", lines_added: 10, lines_deleted: 0, test_lines_added: 0, files: 1, bytes: 200, test_files: 0, test_bytes: 0 },
      { language: "typescript", lines_added: 170, lines_deleted: 10, test_lines_added: 40, files: 2, bytes: 4000, test_files: 1, test_bytes: 1000 },
    ]);
    // コードの中身（raw・contents・blobs）は取りに行かない。パスは残さない
    expect(calls.some((u) => /\/(contents|blobs)\/|raw\.githubusercontent/.test(u))).toBe(false);
    expect(JSON.stringify(langs)).not.toContain("app.ts");
    expect(await all(env.DB, "SELECT * FROM project_size_commits WHERE project_id = ?", p.id)).toEqual([]);

    // 研究データ：TypeScript 160行（うちテスト40行）÷ 15 FP
    const research = await loadResearchData(env, "2026-11-06T00:00:00.000Z");
    const size = research.projectSizes.find((s) => s.headSha === "m1");
    expect(size).toMatchObject({ dominantLanguage: "typescript", linesPerFp: 8, linesPerFpWithTests: 10.7, bytesPerLine: 25, commits: 2 });
    expect(size?.project).toBe("me/final");
    // 書き出しでは、リポジトリの名前を匿名IDに置きかえる
    const { exportView } = await import("../src/estimate/research-data.ts");
    expect(JSON.stringify(exportView(research).projectSizes)).not.toContain("me/final");
    expect(research.counts["projectsMeasured"]).toBeGreaterThanOrEqual(1);
    expect(research.fpFactors).toEqual([{ language: "typescript", projects: 1, medianLinesPerFp: 8, medianLinesPerFpWithTests: 10.7 }]);

    // 運営者の研究データの画面にだけ、言語と係数を出す
    const html = String(<ResearchPage d={research} />);
    expect(html).toContain("言語ごとの FP の係数");
    expect(html).toContain("me/final");
    expect(html).toMatch(/typescript 160（\s*40\s*）/);
  });
});

describe("FP factors per language", () => {
  const lang = (language: string, lines: number, testLines: number): SizeLanguage => ({ language, lines, testLines, files: 1, bytes: 0, testFiles: 0, testBytes: 0 });
  const ts = lang("typescript", 1200, 300);
  const md = lang("markdown", 100, 0);

  it("splits commit lines and tree bytes into languages and tests", () => {
    const lines = commitLangLines([
      { filename: "a/x.py", additions: 5, deletions: 1 },
      { filename: "tests/test_x.py", additions: 3, deletions: 0 },
      { filename: "dist/x.js", additions: 900, deletions: 0 },
    ]);
    expect([...lines.entries()]).toEqual([["python", expect.objectContaining({ linesAdded: 8, linesDeleted: 1, testLinesAdded: 3 })]]);
    const bytes = treeLangBytes([
      { path: "a/x.py", type: "blob", size: 50 },
      { path: "a", type: "tree" },
    ]);
    expect(bytes.get("python")).toMatchObject({ files: 1, bytes: 50 });
  });

  it("counts only code, with and without tests", () => {
    expect(codeLines([ts, md], false)).toBe(900);
    expect(codeLines([ts, md], true)).toBe(1200);
  });

  it("uses only projects where one language is at least 80% of the code", () => {
    expect(dominantLanguage([ts, md])).toBe("typescript");
    expect(dominantLanguage([ts, lang("python", 400, 0)])).toBeNull();

    const size = (linesPerFp: number, withTests: number, dominant: string | null, over: Partial<ResearchProjectSize> = {}): ResearchProjectSize => ({
      project: "me/x",
      projectAnonId: "p",
      completedAt: "",
      finalizedAt: "",
      measuredAt: "",
      features: 1,
      fp: 10,
      fpMissing: 0,
      headSha: null,
      commits: 1,
      mergesSkipped: 0,
      historyTruncated: false,
      treeTruncated: false,
      linesRulesVersion: "2026-10-14.1",
      primaryLanguage: null,
      dominantLanguage: dominant,
      linesPerFp,
      linesPerFpWithTests: withTests,
      bytesPerLine: null,
      languages: [],
      ...over,
    });
    expect(
      fpFactors([
        size(50, 70, "typescript"),
        size(60, 90, "typescript"),
        size(80, 100, "typescript", { historyTruncated: true }), // 履歴を最後まで測れていない：使わない
        size(40, 50, "python", { fpMissing: 1 }), // FP がない機能がある：使わない
        size(30, 40, null), // 言語が混ざっている：使わない
      ]),
    ).toEqual([{ language: "typescript", projects: 2, medianLinesPerFp: 55, medianLinesPerFpWithTests: 80 }]);
  });
});
