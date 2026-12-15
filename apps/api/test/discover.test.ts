import { describe, expect, it } from "vitest";
import { approxTokens, isRequirementsDoc, pathCandidates, scorePath, selectDocs, selectionFingerprint } from "../src/estimate/discover.ts";

describe("finding requirement documents without AI", () => {
  it("skips code, vendored files and boilerplate documents", () => {
    expect(scorePath({ path: "src/index.ts", size: 5000 })).toBeNull();
    expect(scorePath({ path: "node_modules/x/README.md", size: 5000 })).toBeNull();
    expect(scorePath({ path: "CHANGELOG.md", size: 5000 })).toBeNull();
    expect(scorePath({ path: "LICENSE.md", size: 5000 })).toBeNull();
    expect(scorePath({ path: "docs/tiny.md", size: 50 })).toBeNull();
  });

  it("ranks requirement documents above design records and guides", () => {
    const tree = [
      { path: "docs/requirements.md", size: 40_000 },
      { path: "docs/仕様書.md", size: 20_000 },
      { path: "README.md", size: 3_000 },
      { path: "docs/decisions/0001-x.md", size: 2_000 },
      { path: ".github/pull_request_template.md", size: 800 },
      { path: "CLAUDE.md", size: 4_000 },
    ];
    const ranked = pathCandidates(tree).map((c) => c.path);
    expect(ranked.slice(0, 3)).toEqual(["docs/requirements.md", "docs/仕様書.md", "README.md"]);
    expect(ranked).not.toContain(".github/pull_request_template.md");
  });

  it("counts spec as a word even when joined with underscores or hyphens, but not inside other words", () => {
    const at = (path: string) => scorePath({ path, size: 5000 }) ?? 0;
    // aimatch_spec_pack/docs/features/x.md：仕様 45 ＋ 機能 30 − 深さ 3
    expect(at("aimatch_spec_pack/docs/features/project-meetings.md")).toBe(72);
    expect(at("spec-docs/overview.md")).toBeGreaterThanOrEqual(45);
    expect(at("notes/special-thanks.md")).toBe(0);
    expect(at("notes/inspect.md")).toBe(0);
  });

  it("judges a single new document by the same path and content bar as the first build", () => {
    const req = ["# 会議の機能", "## 画面", ...Array.from({ length: 15 }, (_, i) => `- ユーザーは会議${i}に参加できる`), "## 受け入れ条件", "- 議事録が残る"].join("\n");
    expect(isRequirementsDoc("aimatch_spec_pack/docs/features/project-meetings.md", req)).toBe(true);
    // パスが要件定義らしくなく、中身も薄い
    expect(isRequirementsDoc("notes/todo-memo.md", "# メモ\n\nあとで見る。".repeat(30))).toBe(false);
    // 対象外の名前は中身にかかわらず読まない
    expect(isRequirementsDoc("CHANGELOG.md", req)).toBe(false);
  });

  it("does not call AI when nothing looks like a requirement document", () => {
    const sel = selectDocs([{ path: "README.md", text: "# demo\n\n```sh\nnpm i\n```\n", pathScore: 25 }]);
    expect(sel.empty).toBe(true);
  });

  it("selects by score within the token budget", () => {
    const req = "# 要件定義\n## 機能\n" + "- ユーザーは画面からログインできる\n".repeat(30) + "## 受け入れ条件\n- OK\n";
    const sel = selectDocs(
      [
        { path: "docs/requirements.md", text: req, pathScore: 75 },
        { path: "docs/big-spec.md", text: "# 仕様\n## 機能\n" + "あ".repeat(200), pathScore: 60 },
      ],
      approxTokens(req) + 10,
    );
    expect(sel.docs.map((d) => d.path)).toEqual(["docs/requirements.md"]);
  });

  it("gives the same fingerprint regardless of order", async () => {
    const a = [{ path: "a.md", text: "1" }, { path: "b.md", text: "2" }];
    expect(await selectionFingerprint(a)).toBe(await selectionFingerprint([...a].reverse()));
    expect(await selectionFingerprint(a)).not.toBe(await selectionFingerprint([{ path: "a.md", text: "1!" }, { path: "b.md", text: "2" }]));
  });
});
