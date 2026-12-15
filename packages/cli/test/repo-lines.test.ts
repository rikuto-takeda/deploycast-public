import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { claimDailyCount, countRepoLines } from "../src/repo-lines.ts";

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), "atk-lines-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "ignore" });
  git("init", "-q");
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src/a.ts"), "const a = 1;\nconst b = 2;\n");
  writeFileSync(join(dir, "src/b.ts"), "export {};\n");
  writeFileSync(join(dir, "src/a.test.ts"), "test();\ntest();\n");
  writeFileSync(join(dir, "README.md"), "# x\n\ntext\n");
  writeFileSync(join(dir, "pnpm-lock.yaml"), "lock: 1\n".repeat(1000));
  writeFileSync(join(dir, "logo.bin"), Buffer.from([0, 1, 2, 0]));
  writeFileSync(join(dir, "untracked.ts"), "x\n");
  git("add", "src", "README.md", "pnpm-lock.yaml", "logo.bin");
  return dir;
}

describe("counting repository lines on the PC", () => {
  it("counts tracked files per language, excluding lockfiles and binaries, without file names", () => {
    const lines = countRepoLines(repo(), "a".repeat(40), new Date("2026-10-08T00:00:00Z"));
    expect(lines?.languages).toEqual([
      { language: "markdown", files: 1, lines: 3, testFiles: 0, testLines: 0 },
      // テストは本体と分けて数える（files・lines にはテストも含む）
      { language: "typescript", files: 3, lines: 5, testFiles: 1, testLines: 2 },
    ]);
    expect(lines?.truncated).toBe(false);
    expect(JSON.stringify(lines)).not.toContain("a.ts");
  });

  it("counts the whole repository even when the agent runs in a subfolder", () => {
    const dir = repo();
    expect(countRepoLines(join(dir, "src"), "a".repeat(40), new Date())?.languages.map((l) => l.language)).toEqual(["markdown", "typescript"]);
  });

  it("marks the result as partial when the time budget runs out", () => {
    let t = 0;
    const lines = countRepoLines(repo(), "a".repeat(40), new Date(), () => (t += 6_000));
    expect(lines?.truncated).toBe(true);
  });

  it("counts each repository at most once a day", () => {
    const dir = mkdtempSync(join(tmpdir(), "atk-state-"));
    const day1 = new Date("2026-10-08T01:00:00Z");
    expect(claimDailyCount(dir, "h1", day1)).toBe(true);
    expect(claimDailyCount(dir, "h1", new Date("2026-10-08T20:00:00Z"))).toBe(false);
    expect(claimDailyCount(dir, "h2", day1)).toBe(true);
    expect(claimDailyCount(dir, "h1", new Date("2026-10-09T01:00:00Z"))).toBe(true);
  });
});
