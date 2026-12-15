import { describe, expect, it } from "vitest";
import { docChanges, lineDiff, renderChanges } from "../src/estimate/doc-diff.ts";

describe("reading only the changed parts of requirement documents", () => {
  const tracked = new Set(["docs/requirements.md", "README.md"]);
  const isNewDoc = (p: string) => /要件|spec|requirement/i.test(p);

  it("keeps changes to documents read before, and new requirement-like documents", () => {
    const changes = docChanges(
      [
        { filename: "docs/requirements.md", status: "modified", patch: "@@ -1 +1 @@\n-a\n+b" },
        { filename: "src/index.ts", status: "modified", patch: "@@" },
        { filename: "docs/spec-payment.md", status: "added", patch: "@@ -0,0 +1 @@\n+# 決済" },
        { filename: "docs/notes.md", status: "added", patch: "@@" },
        { filename: "README.md", status: "removed" },
        { filename: "docs/要件v2.md", status: "renamed", previous_filename: "docs/requirements-old.md" },
      ],
      tracked,
      isNewDoc,
    );
    expect(changes.map((c) => [c.path, c.status, c.patch !== null])).toEqual([
      ["docs/requirements.md", "modified", true],
      ["docs/spec-payment.md", "added", true],
      ["README.md", "removed", false],
      ["docs/要件v2.md", "renamed", false],
    ]);
  });

  it("builds a diff in code when GitHub does not return a patch", () => {
    const before = ["# 要件", "## 機能", "- ログイン", "- 一覧", "## 対象外", "- 決済"].join("\n");
    const after = ["# 要件", "## 機能", "- ログイン", "- 一覧", "- 決済（追加）", "## 対象外"].join("\n");
    const d = lineDiff(before, after, 1);
    expect(d.split("\n")).toEqual(["@@ -4 +4 @@", " - 一覧", "+- 決済（追加）", " ## 対象外", "-- 決済"]);
    expect(lineDiff(before, before)).toBe("");
  });

  it("renders changes in a stable order", () => {
    const text = renderChanges([
      { path: "b.md", previousPath: null, status: "modified", patch: "@@ x" },
      { path: "a.md", previousPath: null, status: "added", patch: "@@ y" },
    ]);
    expect(text).toBe("=== a.md（追加） ===\n@@ y\n\n=== b.md（変更） ===\n@@ x");
  });
});
