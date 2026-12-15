import { describe, expect, it } from "vitest";
import { isExcludedFile, isTestFile, langLinesOf, languageOf } from "../src/lines.ts";

describe("line counting rules", () => {
  it("excludes lockfiles, generated, vendored and binary files", () => {
    for (const p of ["package-lock.json", "web/pnpm-lock.yaml", "node_modules/x/a.js", "dist/app.js", "a.min.js", "src/__snapshots__/a.snap", "logo.png", "types.d.ts", "go.sum"]) {
      expect(isExcludedFile(p), p).toBe(true);
    }
    for (const p of ["src/index.ts", "README.md", "Dockerfile", "app/models/user.rb"]) expect(isExcludedFile(p), p).toBe(false);
  });

  it("decides the language from the extension", () => {
    expect(languageOf("src/a.tsx")).toBe("typescript");
    expect(languageOf("Dockerfile")).toBe("dockerfile");
    expect(languageOf("x.unknown")).toBe("other");
  });

  it("sums effective lines per language", () => {
    expect(
      langLinesOf([
        { filename: "src/a.ts", additions: 10, deletions: 2 },
        { filename: "src/b.ts", additions: 5, deletions: 0 },
        { filename: "pnpm-lock.yaml", additions: 4000, deletions: 3000 },
        { filename: "README.md", additions: 3, deletions: 1 },
      ]),
    ).toEqual([
      { language: "markdown", additions: 3, deletions: 1, files: 1 },
      { language: "typescript", additions: 15, deletions: 2, files: 2 },
    ]);
  });

  it("tells test code from the main code by file and folder names (ADR 0029)", () => {
    for (const p of ["src/a.test.ts", "src/a.spec.js", "test/helpers.ts", "apps/api/tests/x.py", "pkg/foo_test.go", "spec/user_spec.rb", "tests/test_foo.py", "src/__tests__/a.tsx", "src/FooTest.java", "e2e/login.ts"]) {
      expect(isTestFile(p), p).toBe(true);
    }
    for (const p of ["src/a.ts", "src/testing.ts", "src/contest/a.ts", "src/latest.ts", "src/Tester.java"]) {
      expect(isTestFile(p), p).toBe(false);
    }
  });
});
