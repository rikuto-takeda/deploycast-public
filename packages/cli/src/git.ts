/**
 * git から数値と識別子だけを取る。ファイルパスやコミットメッセージは読んだ直後に捨てる。
 * git がない・リポジトリでない場合はすべて null / 0 を返し、失敗しても例外を投げない。
 */
import { execFileSync } from "node:child_process";
import { isGitHubRepo, normalizeRemoteUrl } from "@deploycast/shared";

/** trim：前後の空白を落とす。行の並びをそのまま読みたいとき（blame の最後の空行など）は false */
export function git(cwd: string, args: readonly string[], trim = true): string | null {
  try {
    const out = execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      timeout: 2_000,
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 8 * 1024 * 1024,
    });
    return trim ? out.trim() : out;
  } catch {
    return null;
  }
}

const SHA = /^[0-9a-f]{7,64}$/;

export interface GitState {
  branch: string | null;
  head: string | null;
  /** リポジトリを見分けるのに使う GitHub のリモートの URL（githubRemote）。GitHub のリモートがなければ origin の URL */
  remoteUrl: string | null;
}

export function gitState(cwd: string): GitState {
  const branch = git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const head = git(cwd, ["rev-parse", "HEAD"]);
  return {
    branch: branch === null || branch === "HEAD" || branch.length === 0 ? null : branch,
    head: head !== null && SHA.test(head) ? head : null,
    remoteUrl: githubRemote(cwd),
  };
}

/**
 * リポジトリを見分けるのに使うリモートの URL。
 * 1. origin が GitHub ならそれ
 * 2. origin がない・GitHub でなければ、ほかの GitHub のリモート（upstream を先に、あとは名前の順）
 * SSH の別名（~/.ssh/config の Host github-work など）は、ssh -G で本当の接続先を確かめ、github.com なら github.com に直す。
 * GitHub のリモートが1つもなければ origin の URL（なければ null）を返す（GitHub 以外として扱われる）
 */
export function githubRemote(cwd: string, resolveSshHost: (host: string) => string | null = sshHostName): string | null {
  const origin = git(cwd, ["remote", "get-url", "origin"]);
  const asGitHub = (url: string | null): string | null => {
    if (url === null) return null;
    const n = normalizeRemoteUrl(url);
    if (n !== null && isGitHubRepo(n)) return url;
    const alias = sshAlias(url);
    if (alias === null) return null;
    const real = resolveSshHost(alias.host);
    return real !== null && real.toLowerCase() === "github.com" ? alias.withHost("github.com") : null;
  };
  const fromOrigin = asGitHub(origin);
  if (fromOrigin !== null) return fromOrigin;
  const names = (git(cwd, ["remote"]) ?? "")
    .split("\n")
    .map((n) => n.trim())
    .filter((n) => n.length > 0 && n !== "origin")
    .sort((a, b) => (a === "upstream" ? -1 : b === "upstream" ? 1 : a < b ? -1 : 1));
  for (const name of names) {
    const url = asGitHub(git(cwd, ["remote", "get-url", name]));
    if (url !== null) return url;
  }
  return origin;
}

/** SSH の URL（git@host:owner/repo、ssh://git@host/owner/repo）のホストと、ホストを差し替えた URL */
function sshAlias(url: string): { host: string; withHost: (h: string) => string } | null {
  const scp = /^([\w.-]+@)([\w.-]+):(.+)$/.exec(url.trim());
  if (scp !== null && !url.includes("://")) {
    const [, user = "", host = "", rest = ""] = scp;
    return { host, withHost: (h) => `${user}${h}:${rest}` };
  }
  const ssh = /^ssh:\/\/([^@/]+@)?([^/:]+)(:\d+)?(\/.+)$/.exec(url.trim());
  if (ssh !== null) {
    const [, user = "", host = "", , rest = ""] = ssh;
    return { host, withHost: (h) => `ssh://${user}${h}${rest}` };
  }
  return null;
}

const sshHosts = new Map<string, string | null>();

/** ~/.ssh/config を当てた本当のホスト名（ssh -G。接続はしない） */
function sshHostName(host: string): string | null {
  if (!/^[\w.-]+$/.test(host)) return null;
  if (sshHosts.has(host)) return sshHosts.get(host) ?? null;
  let real: string | null = null;
  try {
    const out = execFileSync("ssh", ["-G", host], { encoding: "utf8", timeout: 2_000, stdio: ["ignore", "pipe", "ignore"] });
    real = /^hostname\s+(\S+)$/m.exec(out)?.[1] ?? null;
  } catch {
    real = null;
  }
  sshHosts.set(host, real);
  return real;
}

export interface DiffStats {
  filesChanged: number;
  linesAdded: number;
  linesDeleted: number;
}

/** セッション開始時のコミットから、作業ツリー（未コミット分を含む）までの変更量 */
export function diffStats(cwd: string, baseHead: string | null): DiffStats {
  const zero = { filesChanged: 0, linesAdded: 0, linesDeleted: 0 };
  if (baseHead === null) return zero;
  const out = git(cwd, ["diff", "--numstat", baseHead]);
  if (out === null) return zero;
  const stats = { ...zero };
  for (const line of out.split("\n")) {
    // 形式は "追加\t削除\tパス"。パスは使わない。バイナリは "-\t-\t..."
    const [added, deleted] = line.split("\t");
    if (added === undefined || deleted === undefined) continue;
    stats.filesChanged += 1;
    stats.linesAdded += Number.parseInt(added, 10) || 0;
    stats.linesDeleted += Number.parseInt(deleted, 10) || 0;
  }
  return stats;
}

/**
 * セッション開始時のコミット以降に作られたコミットのハッシュ（新しい順、最大500件）。
 * 始めたときにコミットがなかった（HEAD がなかった）ときは、セッションを始めた時刻より後のコミット（ADR 0030 §3）
 */
export function commitsSince(cwd: string, baseHead: string | null, startedAt?: string): string[] {
  if (baseHead === null && startedAt === undefined) return [];
  const range = baseHead !== null ? [`${baseHead}..HEAD`] : [`--since=${startedAt}`, "HEAD"];
  const out = git(cwd, ["rev-list", "--max-count=500", ...range]);
  if (out === null || out.length === 0) return [];
  return out.split("\n").filter((s) => SHA.test(s));
}
