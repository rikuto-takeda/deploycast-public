/**
 * リポジトリ全体の言語ごとの行数を、PC の中で数える（ADR 0010 §1）。AI は使わない。
 * - 対象は git が管理しているファイル（`git ls-files`）。ロックファイル・自動で作られたファイルなどは除く（shared/lines.ts）
 * - エージェントがサブフォルダで動いていても、リポジトリの一番上から数える（ADR 0029）
 * - テストのコードは、言語ごとに本体と分けて数える（ADR 0029）
 * - ファイル名は数えるのに使うだけで、送らない
 * - リポジトリごとに1日1回まで。時間とファイル数に上限を設け、超えたら途中までの数で「途中まで」と印を付ける
 */
import { execFileSync } from "node:child_process";
import { closeSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { FRAMEWORK_RULES_VERSION, frameworksIn, isExcludedFile, isManifest, isTestFile, languageOf, LINES_RULES_VERSION, type RepoLines } from "@deploycast/shared";
import { writeFileAtomic } from "./fs-util.ts";

const MAX_FILES = 50_000;
const MAX_FILE_BYTES = 1_000_000;
const TIME_BUDGET_MS = 10_000;
/** フレームワークの判定で読む依存関係のファイルの数（モノレポで多すぎるときの上限） */
const MAX_MANIFESTS = 50;

/** 依存関係のファイル（package.json など）から、フレームワークの名前だけを出す。中身・パスは送らない（ADR 0010 §7） */
export function detectFrameworks(cwd: string, files: readonly string[]): string[] {
  const found = new Set<string>();
  for (const rel of files.filter(isManifest).slice(0, MAX_MANIFESTS)) {
    try {
      const abs = join(cwd, rel);
      if (statSync(abs).size > MAX_FILE_BYTES) continue;
      for (const f of frameworksIn(rel, readFileSync(abs, "utf8"))) found.add(f);
    } catch {
      // 読めなければ飛ばす
    }
  }
  return [...found].sort();
}

/** リポジトリの一番上のフォルダ。分からなければ null */
export function repoRoot(cwd: string): string | null {
  try {
    const out = execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd, encoding: "utf8", timeout: 5_000, stdio: ["ignore", "pipe", "ignore"] }).trim();
    return out.length > 0 ? out : null;
  } catch {
    return null;
  }
}

function lsFiles(cwd: string): string[] | null {
  try {
    const out = execFileSync("git", ["ls-files", "-z"], { cwd, encoding: "utf8", timeout: 5_000, stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 });
    return out.split("\0").filter((p) => p.length > 0);
  } catch {
    return null;
  }
}

/** 先頭 8KB に NUL があればバイナリとみなす */
function looksBinary(path: string): boolean {
  let fd: number | null = null;
  try {
    fd = openSync(path, "r");
    const buf = Buffer.alloc(8192);
    const n = readSync(fd, buf, 0, buf.length, 0);
    return buf.subarray(0, n).includes(0);
  } catch {
    return true;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

export function countRepoLines(dir: string, head: string, now: Date, clock: () => number = Date.now): RepoLines | null {
  const cwd = repoRoot(dir);
  if (cwd === null) return null;
  const files = lsFiles(cwd);
  if (files === null) return null;
  const started = clock();
  const by = new Map<string, { files: number; lines: number; testFiles: number; testLines: number }>();
  let truncated = files.length > MAX_FILES;
  for (const rel of files.slice(0, MAX_FILES)) {
    if (clock() - started > TIME_BUDGET_MS) {
      truncated = true;
      break;
    }
    if (isExcludedFile(rel)) continue;
    const abs = join(cwd, rel);
    try {
      const st = statSync(abs);
      if (!st.isFile() || st.size > MAX_FILE_BYTES || looksBinary(abs)) continue;
      const text = readFileSync(abs, "utf8");
      const lines = text.length === 0 ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
      const lang = languageOf(rel);
      const row = by.get(lang) ?? { files: 0, lines: 0, testFiles: 0, testLines: 0 };
      row.files += 1;
      row.lines += lines;
      if (isTestFile(rel)) {
        row.testFiles += 1;
        row.testLines += lines;
      }
      by.set(lang, row);
    } catch {
      // 読めないファイル（消えた・権限がない）は飛ばす
    }
  }
  return {
    headSha: head,
    takenAt: now.toISOString(),
    rulesVersion: LINES_RULES_VERSION,
    truncated,
    languages: [...by.entries()].sort((a, b) => a[0].localeCompare(b[0])).slice(0, 200).map(([language, v]) => ({ language, ...v })),
    frameworks: detectFrameworks(cwd, files) as NonNullable<RepoLines["frameworks"]>,
    frameworkRulesVersion: FRAMEWORK_RULES_VERSION,
  };
}

function statePath(stateDir: string): string {
  return join(stateDir, "repo-lines.json");
}

/** このリポジトリを今日もう数えたか。数えていなければ今日の日付を記録して true を返す */
export function claimDailyCount(stateDir: string, repoHmac: string, now: Date): boolean {
  const today = now.toISOString().slice(0, 10);
  let state: Record<string, string> = {};
  try {
    state = JSON.parse(readFileSync(statePath(stateDir), "utf8")) as Record<string, string>;
  } catch {
    // 初回
  }
  if (state[repoHmac] === today) return false;
  state[repoHmac] = today;
  writeFileAtomic(statePath(stateDir), JSON.stringify(state));
  return true;
}
