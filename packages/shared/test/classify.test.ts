import { describe, expect, it } from "vitest";
import {
  classifyDomain,
  classifySize,
  classifyTaskType,
  plannedSizeFromLabels,
  storyPointsFromLabels,
  TAXONOMY_VERSION,
  UNCLASSIFIED,
} from "../src/classify.ts";

describe("classifyTaskType", () => {
  it("prefers labels", () => {
    expect(classifyTaskType({ labels: ["bug"], title: "feat: x" })).toBe("bug");
    expect(classifyTaskType({ labels: ["type: enhancement"] })).toBe("feature");
    expect(classifyTaskType({ labels: ["kind/documentation"] })).toBe("docs");
  });

  it("falls back to the Conventional Commits prefix", () => {
    expect(classifyTaskType({ labels: [], title: "feat(api)!: add endpoint" })).toBe("feature");
    expect(classifyTaskType({ labels: ["help wanted"], title: "fix: crash" })).toBe("bug");
  });

  it("returns null when nothing matches", () => {
    expect(classifyTaskType({ labels: ["question"], title: "Update login" })).toBeNull();
  });
});

describe("classifySize", () => {
  it.each([
    [{ additions: 10, deletions: 5, changedFiles: 1 }, "S"],
    [{ additions: 50, deletions: 0, changedFiles: 3 }, "S"],
    [{ additions: 30, deletions: 30, changedFiles: 2 }, "M"],
    [{ additions: 5, deletions: 0, changedFiles: 4 }, "M"],
    [{ additions: 400, deletions: 1, changedFiles: 2 }, "L"],
    [{ additions: 1, deletions: 0, changedFiles: 16 }, "L"],
  ] as const)("%o → %s", (input, expected) => {
    expect(classifySize(input)).toBe(expected);
  });
});

describe("classifyDomain", () => {
  it("uses a domain label first", () => {
    expect(classifyDomain({ labels: ["Billing"], filePaths: ["src/auth/login.ts"] }).domain).toBe("payment");
  });

  it("votes by file path", () => {
    const r = classifyDomain({
      labels: [],
      filePaths: ["src/auth/login.ts", "src/auth/session.ts", "src/components/Button.tsx"],
    });
    expect(r).toEqual({ domain: "auth", taxonomyVersion: TAXONOMY_VERSION });
  });

  it("does not let accompanying tests and docs win", () => {
    const r = classifyDomain({
      labels: [],
      filePaths: ["migrations/0002_add.sql", "test/a.test.ts", "test/b.test.ts", "README.md"],
    });
    expect(r.domain).toBe("database");
  });

  it("uses test/docs when they are the only signal", () => {
    expect(classifyDomain({ labels: [], filePaths: ["docs/guide.md"] }).domain).toBe("docs");
  });

  it("detects infra files", () => {
    expect(classifyDomain({ labels: [], filePaths: [".github/workflows/ci.yml", "Dockerfile"] }).domain).toBe("infra");
  });

  it("returns unclassified rather than other", () => {
    expect(classifyDomain({ labels: [], filePaths: ["src/lib/util.ts"] }).domain).toBe(UNCLASSIFIED);
  });
});

describe("plannedSizeFromLabels", () => {
  it.each([
    [["size/M"], "M"],
    [["Size: L"], "L"],
    [["size-xs"], "S"],
    [["bug", "XL"], "L"],
    [["s"], "S"],
    [["bug", "sizeable"], null],
    [[], null],
  ] as const)("%j -> %s", (labels, expected) => {
    expect(plannedSizeFromLabels(labels)).toBe(expected);
  });
});

describe("storyPointsFromLabels", () => {
  it.each([
    [["sp:3"], 3],
    [["points/5"], 5],
    [["Story Points: 8"], 8],
    [["estimate 0.5"], 0.5],
    [["pts-13"], 13],
    [["bug", "priority:1"], null],
    [["sp:many"], null],
  ] as const)("%j -> %s", (labels, expected) => {
    expect(storyPointsFromLabels(labels)).toBe(expected);
  });
});
