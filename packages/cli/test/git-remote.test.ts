import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { githubRemote } from "../src/git.ts";
import { tempDir } from "./helpers.ts";

function repo(remotes: Record<string, string>): string {
  const dir = tempDir();
  execFileSync("git", ["init", "-q"], { cwd: dir });
  for (const [name, url] of Object.entries(remotes)) execFileSync("git", ["remote", "add", name, url], { cwd: dir });
  return dir;
}
const aliases = (h: string) => ({ "github-work": "github.com", "gitlab-alias": "gitlab.com" })[h] ?? h;

describe("finding the GitHub remote (A11)", () => {
  it("uses origin when it is on GitHub", () => {
    expect(githubRemote(repo({ origin: "https://github.com/Owner/Repo.git", upstream: "https://github.com/Up/Repo.git" }), aliases)).toBe("https://github.com/Owner/Repo.git");
  });

  it("turns an SSH host alias for github.com into github.com", () => {
    expect(githubRemote(repo({ origin: "git@github-work:Owner/Repo.git" }), aliases)).toBe("git@github.com:Owner/Repo.git");
    expect(githubRemote(repo({ origin: "ssh://git@github-work/Owner/Repo.git" }), aliases)).toBe("ssh://git@github.com/Owner/Repo.git");
  });

  it("falls back to another GitHub remote, upstream first, when origin is missing or not on GitHub", () => {
    expect(githubRemote(repo({ upstream: "https://github.com/Up/Repo.git", another: "https://github.com/A/Repo.git" }), aliases)).toBe("https://github.com/Up/Repo.git");
    expect(githubRemote(repo({ origin: "git@gitlab-alias:Me/Repo.git", mirror: "https://github.com/Me/Repo.git" }), aliases)).toBe("https://github.com/Me/Repo.git");
  });

  it("returns origin as it is when there is no GitHub remote, and null without remotes", () => {
    expect(githubRemote(repo({ origin: "https://gitlab.com/Me/Repo.git" }), aliases)).toBe("https://gitlab.com/Me/Repo.git");
    expect(githubRemote(repo({}), aliases)).toBeNull();
  });
});
