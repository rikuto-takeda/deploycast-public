/**
 * コミットごとの手戻りを数える（ADR 0013）。
 *
 * - コミットの差分（-U0）から、消した・書き換えた元の行の範囲を出し、親コミットで git blame して「いつ・どのコミットで書かれた行か」を取る
 * - 書かれてから REWORK_WINDOW_DAYS 日以内の行を手戻りとして、元のコミットごとに数える
 * - ファイルパスと行の中身は数えた直後に捨てる。返すのは行数とコミットハッシュだけ
 * - コミットの中身は変わらないので、結果は PC に保存して次の送信では計算し直さない
 */
import { readFileSync } from "node:fs";
import { type CommitStat, isExcludedFile, languageOf } from "@deploycast/shared";
import { writeFileAtomic } from "./fs-util.ts";
import { git } from "./git.ts";

/** 数え方の版。日数・上限・数え方を変えたら上げる */
export const REWORK_RULES_VERSION = "2026-10-08.2";
export const REWORK_WINDOW_DAYS = 14;
/** 1回の送信で新しく計算するコミットの数と時間の上限。残りは次の送信で計算する */
const MAX_COMMITS_PER_RUN = 50;
const TIME_BUDGET_MS = 3_000;
const MAX_FILES = 100;
const MAX_RANGES_PER_FILE = 200;
const MAX_ORIGINS = 100;

const SHA = /^[0-9a-f]{7,64}$/;
const BLAME_HEADER = /^([0-9a-f]{40,64}) \d+ \d+(?: \d+)?$/;
const HUNK = /^@@ -(\d+)(?:,(\d+))? \+/;

type Git = (cwd: string, args: readonly string[]) => string | null;
const gitRaw: Git = (cwd, args) => git(cwd, args, false);

export interface PatchSummary {
  added: number;
  deleted: number;
  /** 元のファイルごとの、消した・書き換えた行の範囲（両端を含む） */
  files: { path: string; ranges: [number, number][] }[];
  /** 言語ごとの追加・削除の行数（lockfile・生成物などは除く。パスは判定にだけ使う） */
  langLines: { language: string; additions: number; deletions: number }[];
  /** 変更したファイルの数（数えないファイルを除く） */
  fileCount: number;
}

/** "+++ b/path" の path 部分。消したファイル（/dev/null）は null */
function newPath(rest: string): string | null {
  const raw = unquotePath(rest.split("\t")[0] ?? "");
  if (raw === "/dev/null") return null;
  return raw.startsWith("b/") ? raw.slice(2) : null;
}

/** git の C 形式の引用（"a/\343\201\202.ts" など）を戻す */
export function unquotePath(s: string): string {
  if (!s.startsWith('"') || !s.endsWith('"')) return s;
  const bytes: number[] = [];
  const escapes: Record<string, number> = { a: 7, b: 8, f: 12, n: 10, r: 13, t: 9, v: 11, "\\": 92, '"': 34 };
  const body = s.slice(1, -1);
  for (let i = 0; i < body.length; i++) {
    const ch = body[i] as string;
    if (ch !== "\\") {
      bytes.push(...Buffer.from(ch, "utf8"));
      continue;
    }
    const next = body[i + 1] ?? "";
    const octal = /^[0-7]{3}/.exec(body.slice(i + 1, i + 4));
    if (octal !== null) {
      bytes.push(Number.parseInt(octal[0], 8));
      i += 3;
    } else {
      bytes.push(escapes[next] ?? next.charCodeAt(0));
      i += 1;
    }
  }
  return Buffer.from(bytes).toString("utf8");
}

/** "--- a/path" の path 部分。新しく作ったファイル（/dev/null）は null */
function oldPath(rest: string): string | null {
  const raw = unquotePath(rest.split("\t")[0] ?? "");
  if (raw === "/dev/null") return null;
  return raw.startsWith("a/") ? raw.slice(2) : null;
}

/** git show -U0 の出力から、追加・削除の行数と、元のファイルで消した行の範囲を出す */
export function parsePatch(text: string): PatchSummary {
  const summary: PatchSummary = { added: 0, deleted: 0, files: [], langLines: [], fileCount: 0 };
  const langs = new Map<string, { language: string; additions: number; deletions: number }>();
  let current: { path: string | null; next: string | null; ranges: [number, number][] } | null = null;
  // 今のファイルの言語（数えないファイルなら null）
  let lang: { language: string; additions: number; deletions: number } | null = null;
  const langOf = (c: { path: string | null; next: string | null }) => {
    const p = c.next ?? c.path;
    if (p === null || isExcludedFile(p)) return null;
    summary.fileCount += 1;
    const language = languageOf(p);
    const row = langs.get(language) ?? { language, additions: 0, deletions: 0 };
    langs.set(language, row);
    return row;
  };
  let inHeader = false;
  const flush = () => {
    if (current !== null && current.path !== null && current.ranges.length > 0) summary.files.push({ path: current.path, ranges: current.ranges });
  };
  for (const line of text.split("\n")) {
    if (line.startsWith("diff --git ")) {
      flush();
      current = { path: null, next: null, ranges: [] };
      lang = null;
      inHeader = true;
      continue;
    }
    if (current === null) continue;
    if (line.startsWith("@@ ")) {
      // 見出しは最初の @@ まで。中身の行（"--- " で始まる削除行など）を見出しと取り違えない
      if (inHeader) lang = langOf(current);
      inHeader = false;
      const m = HUNK.exec(line);
      if (m === null) continue;
      const start = Number(m[1]);
      const count = m[2] === undefined ? 1 : Number(m[2]);
      if (count > 0) current.ranges.push([start, start + count - 1]);
      continue;
    }
    if (inHeader) {
      if (line.startsWith("--- ")) current.path = oldPath(line.slice(4));
      else if (line.startsWith("+++ ")) current.next = newPath(line.slice(4));
      continue;
    }
    if (line.startsWith("+")) {
      summary.added += 1;
      if (lang !== null) lang.additions += 1;
    } else if (line.startsWith("-")) {
      summary.deleted += 1;
      if (lang !== null) lang.deletions += 1;
    }
  }
  flush();
  summary.langLines = [...langs.values()].filter((l) => l.additions + l.deletions > 0).sort((a, b) => a.language.localeCompare(b.language));
  return summary;
}

/** git blame --porcelain の出力から、元のコミットごとの行数と author time（秒）を出す。行の中身は読まない */
export function parseBlame(text: string): Map<string, { lines: number; time: number | null }> {
  const out = new Map<string, { lines: number; time: number | null }>();
  let current: string | null = null;
  for (const line of text.split("\n")) {
    if (line.startsWith("\t")) {
      if (current === null) continue;
      const o = out.get(current) ?? { lines: 0, time: null };
      o.lines += 1;
      out.set(current, o);
      continue;
    }
    const header = BLAME_HEADER.exec(line);
    if (header !== null) {
      current = header[1] as string;
      continue;
    }
    if (current !== null && line.startsWith("author-time ")) {
      const o = out.get(current) ?? { lines: 0, time: null };
      o.time = Number.parseInt(line.slice("author-time ".length), 10) || null;
      out.set(current, o);
    }
  }
  return out;
}

const SHOW_ARGS = ["-U0", "-M", "--no-color", "--no-ext-diff", "--src-prefix=a/", "--dst-prefix=b/", "--format="];

/** 1コミット分を数える。マージコミット・読めないコミットは null */
export function analyzeCommit(cwd: string, sha: string, run: Git = gitRaw): CommitStat | null {
  if (!SHA.test(sha)) return null;
  const meta = run(cwd, ["show", "-s", "--format=%P%n%at", sha]);
  if (meta === null) return null;
  const [parentLine = "", timeLine = ""] = meta.split("\n");
  const parents = parentLine.split(" ").filter((p) => SHA.test(p));
  const at = Number.parseInt(timeLine, 10);
  if (parents.length > 1 || !Number.isFinite(at)) return null;
  const patch = run(cwd, ["show", ...SHOW_ARGS, sha]);
  if (patch === null) return null;
  const summary = parsePatch(patch);

  let truncated = summary.files.length > MAX_FILES;
  const origins = new Map<string, { lines: number; time: number | null }>();
  const parent = parents[0];
  if (parent !== undefined) {
    for (const file of summary.files.slice(0, MAX_FILES)) {
      if (file.ranges.length > MAX_RANGES_PER_FILE) truncated = true;
      const ranges = file.ranges.slice(0, MAX_RANGES_PER_FILE).flatMap(([a, b]) => ["-L", `${a},${b}`]);
      const out = run(cwd, ["blame", "--porcelain", ...ranges, parent, "--", file.path]);
      if (out === null) {
        truncated = true;
        continue;
      }
      for (const [origin, o] of parseBlame(out)) {
        const prev = origins.get(origin) ?? { lines: 0, time: o.time };
        prev.lines += o.lines;
        prev.time ??= o.time;
        origins.set(origin, prev);
      }
    }
  }

  const windowSec = REWORK_WINDOW_DAYS * 86_400;
  let recentReplaced = 0;
  let olderReplaced = 0;
  const recent: { sha: string; lines: number }[] = [];
  for (const [origin, o] of origins) {
    const age = o.time === null ? null : at - o.time;
    if (age !== null && age >= 0 && age <= windowSec) {
      recentReplaced += o.lines;
      recent.push({ sha: origin, lines: o.lines });
    } else {
      olderReplaced += o.lines;
    }
  }
  recent.sort((a, b) => b.lines - a.lines || a.sha.localeCompare(b.sha));
  if (recent.length > MAX_ORIGINS) truncated = true;

  return {
    sha,
    authoredAt: new Date(at * 1000).toISOString(),
    linesAdded: summary.added,
    linesDeleted: summary.deleted,
    filesChanged: summary.fileCount,
    recentReplaced,
    olderReplaced,
    origins: recent.slice(0, MAX_ORIGINS),
    truncated,
    rulesVersion: REWORK_RULES_VERSION,
    langLines: summary.langLines.slice(0, 50),
  };
}

interface Cache {
  rulesVersion: string;
  /** null は「数えない（マージ）・数えられない」コミット。何度も試さない */
  stats: Record<string, CommitStat | null>;
}

function loadCache(path: string): Cache {
  try {
    const c = JSON.parse(readFileSync(path, "utf8")) as Cache;
    if (c.rulesVersion === REWORK_RULES_VERSION && typeof c.stats === "object" && c.stats !== null) return c;
  } catch {
    // ないか壊れている：作り直す
  }
  return { rulesVersion: REWORK_RULES_VERSION, stats: {} };
}

/**
 * セッションのコミットの手戻り。保存した結果を使い、まだのものは上限まで計算して保存する。
 * commits は新しい順（commitsSince）。古いものから計算する
 */
export function commitStats(
  cachePath: string,
  cwd: string,
  commits: readonly string[],
  clock: () => number = Date.now,
  run: Git = gitRaw,
): CommitStat[] {
  const cache = loadCache(cachePath);
  const start = clock();
  let computed = 0;
  const out: CommitStat[] = [];
  for (const sha of [...commits].reverse()) {
    if (!(sha in cache.stats)) {
      if (computed >= MAX_COMMITS_PER_RUN || clock() - start > TIME_BUDGET_MS) continue;
      cache.stats[sha] = analyzeCommit(cwd, sha, run);
      computed += 1;
    }
    const s = cache.stats[sha];
    if (s != null) out.push(s);
  }
  if (computed > 0) writeFileAtomic(cachePath, JSON.stringify(cache));
  return out;
}
