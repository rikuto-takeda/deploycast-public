/**
 * 終了したプロジェクトの規模と、言語ごとの FP の係数（1 FP あたりの行数。ADR 0029）。研究用で、画面には出さない。AI は使わない。
 *
 * - 終了：要件定義書の機能がすべて完了し、最後の完了・最後の作業（プロンプトかコミット）から30日、作業がなかった
 * - 終了したら、GitHub から最終の成果物の規模を測る。ソースコードの中身は読まない（ADR 0011）
 *   - 行数：既定のブランチのコミットごとの追加・削除行数（ファイル名と行数だけ）を、言語・テストに分けて足し上げる。マージコミットは飛ばす
 *   - バイト数：最後のコミットのファイル一覧（Git Trees。ファイル名と大きさだけ）。行数の足し上げが狂っていないかを確かめるため
 *   - ファイル名は言語とテストを決めるのに使うだけで、保存しない
 *   - 1回の処理で GitHub を呼べる回数に上限があるので、コミットを少しずつ測り、終わるまで仕事を積み直す
 * - 確定する前に機能が完了でなくなったら（作業が戻ってきた・機能が増えた）、終了を取り消す。確定したら変えない
 * - 係数は「コードの行数 ÷ FP」。文書・設定・データの行は数えない。テストを除いた値と、含めた値の両方を出す
 * - 言語ごとの係数は、その言語がコードの8割以上を占めるプロジェクトだけで出す（複数の言語が混ざると、FP を言語に分けられないため）
 */
import { isExcludedFile, isTestFile, languageOf, LINES_RULES_VERSION, NON_CODE_LANGUAGES } from "@deploycast/shared";
import { all, first, run } from "../db.ts";
import { ghFetch, ghPaginate, installationToken } from "../github/client.ts";
import type { AggregateInput } from "../domain/aggregate.ts";
import type { DashboardData } from "../domain/dashboard-types.ts";

/** 終了とみなすまでの、作業がない日数（機能の確定と同じ。ADR 0011 §3） */
export const PROJECT_QUIET_DAYS = 30;
/** 言語ごとの係数に使う、その言語の割合（コードの行数のうち） */
export const DOMINANT_SHARE = 0.8;
/** 測るコミットの上限（既定のブランチの新しいものから） */
export const MAX_SIZE_COMMITS = 5000;
/** 1回の仕事で詳細を取りに行くコミットの数（1回の処理で外に出せるリクエストの上限に収める） */
export const COMMITS_PER_JOB = 40;

/** 日本時間の日付の終わり（翌日 0時）の UTC 時刻 */
function endOfJstDay(date: string): number {
  return Date.parse(`${date}T00:00:00+09:00`) + 86_400_000;
}

/** 全機能が完了していれば、完了の日時（最後に完了した機能）。そうでなければ null */
export function projectCompletedAt(tasks: DashboardData["tasks"]): string | null {
  const features = tasks.filter((t) => t.kind === "feature");
  if (features.length === 0 || features.some((t) => t.state !== "done" || t.closedAt === null)) return null;
  return features.map((t) => t.closedAt as string).sort().at(-1) ?? null;
}

/** 確定する日時：完了と最後の作業の遅いほうから30日後 */
export function projectFinalizeAt(completedAt: string, lastWorkOn: string | null): string {
  const last = Math.max(Date.parse(completedAt), lastWorkOn === null ? 0 : endOfJstDay(lastWorkOn));
  return new Date(last + PROJECT_QUIET_DAYS * 86_400_000).toISOString();
}

/** 毎日の記録（recordForecast）から呼ぶ。終了を記録し、30日静かなら確定して、GitHub から測る仕事を積む */
export async function recordProjectSize(env: Env, input: AggregateInput, tasks: DashboardData["tasks"], now: string): Promise<void> {
  const db = env.DB;
  const projectId = input.project.id;
  const existing = await first<{ finalized_at: string | null }>(db, "SELECT finalized_at FROM project_sizes WHERE project_id = ?", projectId);
  if (existing?.finalized_at != null) return;
  const completedAt = input.plan === "ready" ? projectCompletedAt(tasks) : null;
  if (completedAt === null) {
    if (existing !== null) await run(db, "DELETE FROM project_sizes WHERE project_id = ? AND finalized_at IS NULL", projectId);
    return;
  }
  const lastWorkOn = (input.pace?.days ?? []).map((d) => d.date).sort().at(-1) ?? null;
  const fps = input.features.map((f) => f.fp ?? null);
  const fp = fps.reduce<number>((a, x) => a + (x ?? 0), 0);
  const fpMissing = fps.filter((x) => x === null || x <= 0).length;
  const finalize = projectFinalizeAt(completedAt, lastWorkOn) <= now;
  const primary = await first<{ primary_language: string | null }>(db, "SELECT primary_language FROM projects WHERE id = ?", projectId);
  await run(
    db,
    `INSERT INTO project_sizes (project_id, completed_at, last_work_on, finalized_at, wbs_version_id, features, fp, fp_missing, primary_language, measure_status, recorded_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (project_id) DO UPDATE SET completed_at = excluded.completed_at, last_work_on = excluded.last_work_on,
       finalized_at = excluded.finalized_at, wbs_version_id = excluded.wbs_version_id, features = excluded.features, fp = excluded.fp,
       fp_missing = excluded.fp_missing, primary_language = excluded.primary_language, measure_status = excluded.measure_status,
       recorded_at = excluded.recorded_at`,
    projectId,
    completedAt,
    lastWorkOn,
    finalize ? now : null,
    input.wbsVersionId ?? null,
    input.features.length,
    fp > 0 ? fp : null,
    fpMissing,
    primary?.primary_language ?? null,
    finalize ? "pending" : null,
    now,
  );
  if (finalize) await env.JOBS.send({ type: "measure_size", projectId });
}

// GitHub から測る ----------------------------------------------------------------

interface LangTotals {
  linesAdded: number;
  linesDeleted: number;
  testLinesAdded: number;
  testLinesDeleted: number;
  files: number;
  bytes: number;
  testFiles: number;
  testBytes: number;
}

const emptyTotals = (): LangTotals => ({ linesAdded: 0, linesDeleted: 0, testLinesAdded: 0, testLinesDeleted: 0, files: 0, bytes: 0, testFiles: 0, testBytes: 0 });

/** コミットの変更ファイルから、言語ごとの追加・削除行数（テストを分けて）。数えないファイルは除く。ファイル名は返さない */
export function commitLangLines(files: readonly { filename: string; additions: number; deletions: number }[]): Map<string, LangTotals> {
  const by = new Map<string, LangTotals>();
  for (const f of files) {
    if (isExcludedFile(f.filename)) continue;
    const lang = languageOf(f.filename);
    const row = by.get(lang) ?? emptyTotals();
    row.linesAdded += f.additions;
    row.linesDeleted += f.deletions;
    if (isTestFile(f.filename)) {
      row.testLinesAdded += f.additions;
      row.testLinesDeleted += f.deletions;
    }
    by.set(lang, row);
  }
  return by;
}

/** ファイル一覧（Git Trees）から、言語ごとのファイル数・バイト数（テストを分けて）。ファイル名は返さない */
export function treeLangBytes(entries: readonly { path: string; type: string; size?: number }[]): Map<string, LangTotals> {
  const by = new Map<string, LangTotals>();
  for (const e of entries) {
    if (e.type !== "blob" || isExcludedFile(e.path)) continue;
    const lang = languageOf(e.path);
    const row = by.get(lang) ?? emptyTotals();
    row.files += 1;
    row.bytes += e.size ?? 0;
    if (isTestFile(e.path)) {
      row.testFiles += 1;
      row.testBytes += e.size ?? 0;
    }
    by.set(lang, row);
  }
  return by;
}

/** 言語ごとに足す。sha を渡すと、そのコミットをまだ測っていないときだけ足す（同じ仕事が重なっても二重に数えない） */
function addTotals(db: D1Database, projectId: string, by: Map<string, LangTotals>, sha: string | null = null): D1PreparedStatement[] {
  return [...by.entries()].map(([language, t]) =>
    db
      .prepare(
        `INSERT INTO project_size_languages (project_id, language, lines_added, lines_deleted, test_lines_added, test_lines_deleted, files, bytes, test_files, test_bytes)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
          WHERE ?11 IS NULL OR EXISTS (SELECT 1 FROM project_size_commits c WHERE c.project_id = ?1 AND c.sha = ?11 AND c.measured = 0)
         ON CONFLICT (project_id, language) DO UPDATE SET
           lines_added = lines_added + excluded.lines_added, lines_deleted = lines_deleted + excluded.lines_deleted,
           test_lines_added = test_lines_added + excluded.test_lines_added, test_lines_deleted = test_lines_deleted + excluded.test_lines_deleted,
           files = files + excluded.files, bytes = bytes + excluded.bytes, test_files = test_files + excluded.test_files, test_bytes = test_bytes + excluded.test_bytes`,
      )
      .bind(projectId, language, t.linesAdded, t.linesDeleted, t.testLinesAdded, t.testLinesDeleted, t.files, t.bytes, t.testFiles, t.testBytes, sha),
  );
}

interface CommitListItem {
  sha: string;
  parents?: { sha: string }[];
}

/**
 * キューの仕事 measure_size。1回目はコミットの一覧とファイル一覧を取り、2回目からはコミットを COMMITS_PER_JOB 件ずつ測る。
 * 1件ずつ「足す」と「測った印」を同じバッチで書くので、途中で失敗してやり直しても二重に数えない
 */
export async function measureProjectSize(env: Env, projectId: string, now: string): Promise<void> {
  const db = env.DB;
  const size = await first<{ measure_status: string | null }>(db, "SELECT measure_status FROM project_sizes WHERE project_id = ? AND finalized_at IS NOT NULL", projectId);
  if (size === null || (size.measure_status !== "pending" && size.measure_status !== "running")) return;
  const p = await first<{ full_name: string; installation_id: number; default_branch: string | null }>(
    db,
    "SELECT full_name, installation_id, default_branch FROM projects WHERE id = ? AND removed_at IS NULL",
    projectId,
  );
  if (p === null) {
    await run(db, "UPDATE project_sizes SET measure_status = 'failed' WHERE project_id = ?", projectId);
    return;
  }
  const token = await installationToken(env, p.installation_id);

  if (size.measure_status === "pending") {
    const branch = p.default_branch ?? ((await (await ghFetch(token, `/repos/${p.full_name}`)).json()) as { default_branch: string }).default_branch;
    const list = await ghPaginate<CommitListItem>(
      token,
      `/repos/${p.full_name}/commits?sha=${encodeURIComponent(branch)}&per_page=100`,
      (b) => (b as CommitListItem[]).map((c) => ({ sha: c.sha, parents: c.parents ?? [] })),
      Math.ceil(MAX_SIZE_COMMITS / 100),
    );
    const head = list[0]?.sha ?? null;
    if (head === null) {
      await run(db, "UPDATE project_sizes SET measure_status = 'failed', branch = ? WHERE project_id = ?", branch, projectId);
      return;
    }
    const commits = list.filter((c) => (c.parents?.length ?? 0) <= 1).map((c) => c.sha);
    const tree = (await (await ghFetch(token, `/repos/${p.full_name}/git/trees/${head}?recursive=1`)).json()) as {
      tree?: { path: string; type: string; size?: number }[];
      truncated?: boolean;
    };
    await run(db, "DELETE FROM project_size_languages WHERE project_id = ?", projectId);
    await run(db, "DELETE FROM project_size_commits WHERE project_id = ?", projectId);
    await db.batch([
      ...addTotals(db, projectId, treeLangBytes(tree.tree ?? [])),
      db
        .prepare("INSERT OR IGNORE INTO project_size_commits (project_id, sha) SELECT ?, value FROM json_each(?)")
        .bind(projectId, JSON.stringify(commits)),
      db
        .prepare(
          `UPDATE project_sizes SET measure_status = 'running', head_sha = ?, branch = ?, commits_total = ?, commits_measured = 0, merges_skipped = ?,
             history_truncated = ?, tree_truncated = ?, lines_rules_version = ? WHERE project_id = ?`,
        )
        .bind(head, branch, commits.length, list.length - commits.length, list.length >= MAX_SIZE_COMMITS ? 1 : 0, tree.truncated === true ? 1 : 0, LINES_RULES_VERSION, projectId),
    ]);
    await env.JOBS.send({ type: "measure_size", projectId });
    return;
  }

  const batch = await all<{ sha: string }>(db, "SELECT sha FROM project_size_commits WHERE project_id = ? AND measured = 0 ORDER BY sha LIMIT ?", projectId, COMMITS_PER_JOB);
  for (const { sha } of batch) {
    const files = await ghPaginate<{ filename: string; additions: number; deletions: number }>(
      token,
      `/repos/${p.full_name}/commits/${sha}?per_page=100`,
      (b) => ((b as { files?: { filename: string; additions: number; deletions: number }[] }).files ?? []).map((f) => ({ filename: f.filename, additions: f.additions, deletions: f.deletions })),
      30,
    );
    await db.batch([
      ...addTotals(db, projectId, commitLangLines(files), sha),
      db
        .prepare(
          "UPDATE project_sizes SET commits_measured = commits_measured + 1 WHERE project_id = ?1 AND EXISTS (SELECT 1 FROM project_size_commits c WHERE c.project_id = ?1 AND c.sha = ?2 AND c.measured = 0)",
        )
        .bind(projectId, sha),
      db.prepare("UPDATE project_size_commits SET measured = 1 WHERE project_id = ? AND sha = ?").bind(projectId, sha),
    ]);
  }
  const left = await first<{ n: number }>(db, "SELECT COUNT(*) AS n FROM project_size_commits WHERE project_id = ? AND measured = 0", projectId);
  if ((left?.n ?? 0) > 0) {
    await env.JOBS.send({ type: "measure_size", projectId });
    return;
  }
  await run(db, "UPDATE project_sizes SET measure_status = 'done', measured_at = ? WHERE project_id = ?", now, projectId);
  await run(db, "DELETE FROM project_size_commits WHERE project_id = ?", projectId);
}

// 研究データ ------------------------------------------------------------------

export interface SizeLanguage {
  language: string;
  /** 行数（追加 − 削除の足し上げ）と、うちテスト */
  lines: number;
  testLines: number;
  /** 最後のコミットのファイル数・バイト数と、うちテスト */
  files: number;
  bytes: number;
  testFiles: number;
  testBytes: number;
}

/** コードの行数（文書・設定・データを除く）。withTests が false なら、テストも除く */
export function codeLines(languages: readonly SizeLanguage[], withTests: boolean): number {
  return languages.filter((l) => !NON_CODE_LANGUAGES.has(l.language)).reduce((a, l) => a + (withTests ? l.lines : l.lines - l.testLines), 0);
}

/** コードの8割以上を占める言語。なければ null */
export function dominantLanguage(languages: readonly SizeLanguage[]): string | null {
  const code = languages.filter((l) => !NON_CODE_LANGUAGES.has(l.language));
  const total = code.reduce((a, l) => a + Math.max(0, l.lines), 0);
  if (total === 0) return null;
  const top = [...code].sort((a, b) => b.lines - a.lines)[0];
  return top !== undefined && top.lines / total >= DOMINANT_SHARE ? top.language : null;
}

export interface ResearchProjectSize {
  /** リポジトリの名前（運営者の画面だけ。書き出しでは匿名IDに置きかえる） */
  project: string;
  projectAnonId: string;
  completedAt: string;
  finalizedAt: string;
  measuredAt: string;
  features: number;
  fp: number | null;
  fpMissing: number;
  headSha: string | null;
  commits: number | null;
  mergesSkipped: number;
  historyTruncated: boolean;
  treeTruncated: boolean;
  linesRulesVersion: string | null;
  primaryLanguage: string | null;
  dominantLanguage: string | null;
  /** コードの行数 ÷ FP（テストを除く／含む） */
  linesPerFp: number | null;
  linesPerFpWithTests: number | null;
  /** コードの1行あたりのバイト数（行数の足し上げとファイル一覧が食い違っていないかの目安） */
  bytesPerLine: number | null;
  languages: (SizeLanguage & { linesPerFp: number | null })[];
}

export interface FpFactor {
  language: string;
  projects: number;
  /** 1 FP あたりの行数の中央値（テストを除く／含む） */
  medianLinesPerFp: number | null;
  medianLinesPerFpWithTests: number | null;
}

const round1 = (x: number) => Math.round(x * 10) / 10;

function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? (s[m] as number) : ((s[m - 1] as number) + (s[m] as number)) / 2;
}

/** 測り終えたプロジェクトの規模（研究データ用） */
export async function loadProjectSizes(db: D1Database, anon: (kind: "project", id: string) => Promise<string>): Promise<ResearchProjectSize[]> {
  const [rows, langs] = await Promise.all([
    all<{
      project_id: string;
      full_name: string;
      completed_at: string;
      finalized_at: string;
      measured_at: string;
      features: number;
      fp: number | null;
      fp_missing: number;
      head_sha: string | null;
      commits_total: number | null;
      merges_skipped: number;
      history_truncated: number;
      tree_truncated: number;
      lines_rules_version: string | null;
      primary_language: string | null;
    }>(db, "SELECT s.*, p.full_name FROM project_sizes s JOIN projects p ON p.id = s.project_id WHERE s.measure_status = 'done' ORDER BY p.full_name"),
    all<{
      project_id: string;
      language: string;
      lines_added: number;
      lines_deleted: number;
      test_lines_added: number;
      test_lines_deleted: number;
      files: number;
      bytes: number;
      test_files: number;
      test_bytes: number;
    }>(db, "SELECT l.* FROM project_size_languages l JOIN project_sizes p ON p.project_id = l.project_id WHERE p.measure_status = 'done' ORDER BY l.language"),
  ]);
  return Promise.all(
    rows.map(async (r) => {
      const languages: SizeLanguage[] = langs
        .filter((l) => l.project_id === r.project_id)
        .map((l) => ({
          language: l.language,
          lines: l.lines_added - l.lines_deleted,
          testLines: l.test_lines_added - l.test_lines_deleted,
          files: l.files,
          bytes: l.bytes,
          testFiles: l.test_files,
          testBytes: l.test_bytes,
        }));
      const per = (lines: number) => (r.fp === null || r.fp <= 0 ? null : round1(lines / r.fp));
      const code = codeLines(languages, true);
      const codeBytes = languages.filter((l) => !NON_CODE_LANGUAGES.has(l.language)).reduce((a, l) => a + l.bytes, 0);
      return {
        project: r.full_name,
        projectAnonId: await anon("project", r.project_id),
        completedAt: r.completed_at,
        finalizedAt: r.finalized_at,
        measuredAt: r.measured_at,
        features: r.features,
        fp: r.fp,
        fpMissing: r.fp_missing,
        headSha: r.head_sha,
        commits: r.commits_total,
        mergesSkipped: r.merges_skipped,
        historyTruncated: r.history_truncated === 1,
        treeTruncated: r.tree_truncated === 1,
        linesRulesVersion: r.lines_rules_version,
        primaryLanguage: r.primary_language,
        dominantLanguage: dominantLanguage(languages),
        linesPerFp: per(codeLines(languages, false)),
        linesPerFpWithTests: per(code),
        bytesPerLine: code > 0 ? round1(codeBytes / code) : null,
        languages: languages.map((l) => ({ ...l, linesPerFp: NON_CODE_LANGUAGES.has(l.language) ? null : per(l.lines - l.testLines) })),
      };
    }),
  );
}

/**
 * 言語ごとの FP の係数。その言語がコードの8割以上を占め、FP がすべての機能にあり、履歴を最後まで測れたプロジェクトだけを使う
 */
export function fpFactors(sizes: readonly ResearchProjectSize[]): FpFactor[] {
  const by = new Map<string, ResearchProjectSize[]>();
  for (const s of sizes) {
    if (s.dominantLanguage === null || s.fp === null || s.fpMissing > 0 || s.historyTruncated) continue;
    by.set(s.dominantLanguage, [...(by.get(s.dominantLanguage) ?? []), s]);
  }
  return [...by.entries()]
    .map(([language, xs]) => {
      const without = median(xs.flatMap((x) => (x.linesPerFp === null ? [] : [x.linesPerFp])));
      const withTests = median(xs.flatMap((x) => (x.linesPerFpWithTests === null ? [] : [x.linesPerFpWithTests])));
      return { language, projects: xs.length, medianLinesPerFp: without === null ? null : round1(without), medianLinesPerFpWithTests: withTests === null ? null : round1(withTests) };
    })
    .sort((a, b) => b.projects - a.projects || a.language.localeCompare(b.language));
}
