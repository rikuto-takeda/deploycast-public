import { describe, expect, it } from "vitest";
import { issueNumberFromBranch, issueRefsFromText } from "../src/issue-refs.ts";

describe("issueNumberFromBranch", () => {
  it.each([
    ["123-fix-login", 123],
    ["123", 123],
    ["feature/123-login", 123],
    ["feature/#45", 45],
    ["feature/#45-stripe", 45],
    ["issue-77", 77],
    ["issues/77-x", 77],
    ["gh-9-docs", 9],
    ["user/fix/12_typo", 12],
  ])("%s → %d", (branch, expected) => {
    expect(issueNumberFromBranch(branch)).toBe(expected);
  });

  it.each(["main", "fix-404-page", "release/2026-10", "release/2026.10.1", "v2-migration", "feature/login", "0-start"])(
    "%s → null",
    (branch) => {
      expect(issueNumberFromBranch(branch)).toBeNull();
    },
  );
});

describe("issueRefsFromText", () => {
  it("separates closing keywords from mentions", () => {
    expect(issueRefsFromText("Fixes #12, see #13 and #12")).toEqual({ closes: [12], mentions: [13] });
  });

  it.each(["Closes #5", "closed #5", "Resolves: #5", "fix #5", "FIXED #5"])("treats %s as closing", (text) => {
    expect(issueRefsFromText(text).closes).toEqual([5]);
  });

  it("ignores cross-repo references and URLs fragments", () => {
    expect(issueRefsFromText("see other/repo#5 and https://x.test/page#7")).toEqual({ closes: [], mentions: [] });
  });

  it("returns empty lists when nothing is referenced", () => {
    expect(issueRefsFromText("chore: bump deps")).toEqual({ closes: [], mentions: [] });
  });
});
