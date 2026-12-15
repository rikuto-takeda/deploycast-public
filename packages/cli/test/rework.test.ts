import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commitStatSchema } from "@deploycast/shared";
import { describe, expect, it } from "vitest";
import { languageOf } from "@deploycast/shared";
import { analyzeCommit, commitStats, parseBlame, parsePatch, unquotePath } from "../src/rework.ts";

const NOW = Date.parse("2026-10-08T00:00:00Z") / 1000;
const DAY = 86_400;

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "atk-rework-"));
  const git = (args: string[], at?: number) =>
    execFileSync("git", args, {
      cwd: dir,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "t",
        GIT_AUTHOR_EMAIL: "t@example.com",
        GIT_COMMITTER_NAME: "t",
        GIT_COMMITTER_EMAIL: "t@example.com",
        ...(at === undefined ? {} : { GIT_AUTHOR_DATE: `@${at} +0000`, GIT_COMMITTER_DATE: `@${at} +0000` }),
      },
    }).trim();
  git(["init", "-q", "-b", "main"]);
  const commit = (files: Record<string, string>, at: number) => {
    for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body);
    git(["add", "-A"]);
    git(["commit", "-q", "-m", "SECRET-MESSAGE"], at);
    return git(["rev-parse", "HEAD"]);
  };
  return { dir, git, commit };
}

describe("parsing diffs and blame without keeping content", () => {
  it("reads deleted ranges per original file, and does not mistake a deleted '-- ' line for a header", () => {
    const patch = [
      "diff --git a/x.sql b/x.sql",
      "index 1..2 100644",
      "--- a/x.sql",
      "+++ b/x.sql",
      "@@ -3,2 +3 @@",
      "--- a comment",
      "-select 1;",
      "+select 2;",
      "@@ -9,0 +9,1 @@",
      "+added",
      "diff --git a/new.ts b/new.ts",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/new.ts",
      "@@ -0,0 +1 @@",
      "+x",
      // ロックファイルは言語別の行数に数えない（全体の行数には入る）
      "diff --git a/pnpm-lock.yaml b/pnpm-lock.yaml",
      "--- a/pnpm-lock.yaml",
      "+++ b/pnpm-lock.yaml",
      "@@ -0,0 +1,2 @@",
      "+a",
      "+b",
    ].join("\n");
    expect(parsePatch(patch)).toEqual({
      added: 5,
      deleted: 2,
      files: [{ path: "x.sql", ranges: [[3, 4]] }],
      langLines: [
        { language: languageOf("x.sql"), additions: 2, deletions: 2 },
        { language: "typescript", additions: 1, deletions: 0 },
      ].sort((a, b) => a.language.localeCompare(b.language)),
      // pnpm-lock.yaml は数えない
      fileCount: 2,
    });
  });

  it("unquotes git's C-style paths", () => {
    expect(unquotePath('"a/\\343\\201\\202 b.ts"')).toBe("a/あ b.ts");
    expect(unquotePath("a/plain.ts")).toBe("a/plain.ts");
  });

  it("counts blamed lines per origin commit", () => {
    const a = "a".repeat(40);
    const b = "b".repeat(40);
    const out = [`${a} 1 1 2`, "author-time 100", "filename x", "\tline", `${a} 2 2`, "\t", `${b} 5 3 1`, "author-time 200", "\tother", ""].join("\n");
    expect(parseBlame(out)).toEqual(
      new Map([
        [a, { lines: 2, time: 100 }],
        [b, { lines: 1, time: 200 }],
      ]),
    );
  });
});

describe("counting rework per commit with git blame", () => {
  it("splits replaced lines into recent (within 14 days, per origin commit) and older", () => {
    const r = repo();
    const old = r.commit({ "あ b.ts": "o1\no2\no3\n" }, NOW - 30 * DAY);
    const recent = r.commit({ "あ b.ts": "o1\nn2\nn3\n" }, NOW - 5 * DAY);
    const head = r.commit({ "あ b.ts": "x1\ny2\nn3\nz\n" }, NOW);

    const stat = analyzeCommit(r.dir, head);
    expect(stat).toMatchObject({
      sha: head,
      authoredAt: "2026-10-08T00:00:00.000Z",
      linesAdded: 3,
      linesDeleted: 2,
      recentReplaced: 1,
      olderReplaced: 1,
      origins: [{ sha: recent, lines: 1 }],
      truncated: false,
    });
    expect(old).not.toBe(recent);
    // 送るデータにファイル名・行の中身・コミットメッセージは入らない
    const json = JSON.stringify(commitStatSchema.parse(stat));
    for (const secret of ["b.ts", "あ", "y2", "SECRET-MESSAGE"]) expect(json).not.toContain(secret);
  });

  it("counts nothing as rework for the first commit, and skips merge commits", () => {
    const r = repo();
    const root = r.commit({ "a.ts": "1\n2\n" }, NOW - DAY);
    expect(analyzeCommit(r.dir, root)).toMatchObject({ linesAdded: 2, recentReplaced: 0, olderReplaced: 0, origins: [] });

    r.git(["checkout", "-q", "-b", "side"]);
    r.commit({ "b.ts": "b\n" }, NOW - DAY);
    r.git(["checkout", "-q", "main"]);
    r.commit({ "c.ts": "c\n" }, NOW - DAY);
    r.git(["merge", "-q", "--no-edit", "side"], NOW);
    expect(analyzeCommit(r.dir, r.git(["rev-parse", "HEAD"]))).toBeNull();
  });

  it("keeps results per commit and does not recompute them on the next send", () => {
    const r = repo();
    const a = r.commit({ "a.ts": "1\n2\n" }, NOW - DAY);
    const b = r.commit({ "a.ts": "1\n3\n" }, NOW);
    const cache = join(mkdtempSync(join(tmpdir(), "atk-state-")), "s.commits.json");

    let calls = 0;
    const counting = (cwd: string, args: readonly string[]) => {
      calls += 1;
      return execFileSync("git", args, { cwd, encoding: "utf8" });
    };
    const first = commitStats(cache, r.dir, [b, a], Date.now, counting);
    expect(first.map((s) => s.sha)).toEqual([a, b]);
    expect(first[1]?.origins).toEqual([{ sha: a, lines: 1 }]);
    const before = calls;
    expect(commitStats(cache, r.dir, [b, a], Date.now, counting)).toEqual(first);
    expect(calls).toBe(before);
  });

  it("stops at the time budget and leaves the rest for the next send", () => {
    const r = repo();
    const a = r.commit({ "a.ts": "1\n" }, NOW - DAY);
    const b = r.commit({ "a.ts": "2\n" }, NOW);
    const cache = join(mkdtempSync(join(tmpdir(), "atk-state-")), "s.commits.json");
    let t = 0;
    // 1件目を計算した後に時間切れ
    const clock = () => (t += 2_000);
    expect(commitStats(cache, r.dir, [b, a], clock).map((s) => s.sha)).toEqual([a]);
    expect(commitStats(cache, r.dir, [b, a]).map((s) => s.sha)).toEqual([a, b]);
  });
});
