import { describe, expect, it } from "vitest";
import { isGitHubRepo, normalizeRemoteUrl, repoHmac } from "../src/repo.ts";

describe("normalizeRemoteUrl", () => {
  it.each([
    ["https://github.com/Owner/Repo.git", "github.com/owner/repo"],
    ["https://github.com/owner/repo", "github.com/owner/repo"],
    ["https://github.com/owner/repo/", "github.com/owner/repo"],
    ["https://x-access-token:secret@github.com/Owner/Repo.git", "github.com/owner/repo"],
    ["git@github.com:Owner/Repo.git", "github.com/owner/repo"],
    ["ssh://git@github.com/Owner/Repo.git", "github.com/owner/repo"],
    ["https://gitlab.com/group/project.git", "gitlab.com/group/project"],
  ])("%s → %s", (input, expected) => {
    expect(normalizeRemoteUrl(input)).toBe(expected);
  });

  it.each(["", "not a url", "file:///tmp/repo", "https://github.com/only-owner", "https://gitlab.com/a/b/c"])(
    "rejects %s",
    (input) => {
      expect(normalizeRemoteUrl(input)).toBeNull();
    },
  );

  it("never keeps credentials", () => {
    expect(normalizeRemoteUrl("https://user:token@github.com/o/r.git")).not.toContain("token");
  });
});

describe("isGitHubRepo", () => {
  it("accepts only github.com", () => {
    expect(isGitHubRepo("github.com/o/r")).toBe(true);
    expect(isGitHubRepo("gitlab.com/o/r")).toBe(false);
  });
});

describe("repoHmac", () => {
  it("is deterministic per key and differs across keys", async () => {
    const a1 = await repoHmac("key-a", "github.com/o/r");
    const a2 = await repoHmac("key-a", "github.com/o/r");
    const b = await repoHmac("key-b", "github.com/o/r");
    expect(a1).toMatch(/^[0-9a-f]{64}$/);
    expect(a1).toBe(a2);
    expect(a1).not.toBe(b);
  });

  it("matches the RFC 4231 test vector", async () => {
    // RFC 4231 test case 2
    const mac = await repoHmac("Jefe", "what do ya want for nothing?");
    expect(mac).toBe("5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");
  });
});
