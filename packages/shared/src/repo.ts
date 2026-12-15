/**
 * リポジトリの対応づけ（要件定義書 §4.1.6、ADR 0006）。
 * PC側とサーバー側で同じ関数を使い、同じ値になることを保証する。
 */

/**
 * git の remote URL を `host/owner/repo`（小文字、`.git` なし）にそろえる。
 * 解釈できない URL は null。
 *
 * 対応する形式：
 * - https://github.com/Owner/Repo.git（認証情報付きも可）
 * - git@github.com:Owner/Repo.git
 * - ssh://git@github.com/Owner/Repo.git
 */
export function normalizeRemoteUrl(remote: string): string | null {
  const trimmed = remote.trim();
  let host: string;
  let path: string;

  const scp = /^[\w.-]+@([\w.-]+):(.+)$/.exec(trimmed);
  if (scp?.[1] !== undefined && scp[2] !== undefined && !trimmed.includes("://")) {
    host = scp[1];
    path = scp[2];
  } else {
    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      return null;
    }
    if (!["https:", "http:", "ssh:", "git:"].includes(url.protocol)) return null;
    host = url.hostname;
    path = url.pathname;
  }

  const segments = path
    .replace(/\.git\/?$/i, "")
    .split("/")
    .filter((s) => s.length > 0);
  if (segments.length !== 2) return null;
  return `${host}/${segments.join("/")}`.toLowerCase();
}

export function isGitHubRepo(normalized: string): boolean {
  return normalized.startsWith("github.com/");
}

/** ユーザーごとの鍵で HMAC-SHA256 を計算し、16進文字列で返す。Node と Workers の両方で動く */
export async function repoHmac(key: string, normalized: string): Promise<string> {
  const enc = new TextEncoder();
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    enc.encode(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", cryptoKey, enc.encode(normalized));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}
