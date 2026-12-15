/**
 * GitHub API の呼び出し。GitHub の読み取りに AI は使わない（設計原則）。
 * - App として：JWT → インストールトークン（KV に約50分キャッシュ）
 * - ユーザーとして：GitHub App のユーザー認可（OAuth）で得たトークン
 */
import { fromBase64, toBase64Url } from "../lib/crypto.ts";

const API = "https://api.github.com";
const API_VERSION = "2022-11-28";

export interface GitHubAppConfig {
  appId: string;
  /** PKCS#8 形式の PEM（GitHub が発行する PKCS#1 鍵は openssl で変換して登録する） */
  privateKey: string;
  clientId: string;
  clientSecret: string;
}

export function appConfig(env: Env): GitHubAppConfig {
  return {
    appId: env.GITHUB_APP_ID,
    privateKey: env.GITHUB_APP_PRIVATE_KEY,
    clientId: env.GITHUB_CLIENT_ID,
    clientSecret: env.GITHUB_CLIENT_SECRET,
  };
}

export class GitHubError extends Error {
  constructor(
    readonly status: number,
    readonly path: string,
  ) {
    super(`GitHub API ${status} for ${path}`);
  }
}

export async function ghFetch(token: string, path: string, init: RequestInit = {}, scheme = "Bearer"): Promise<Response> {
  const res = await fetch(path.startsWith("http") ? path : `${API}${path}`, {
    ...init,
    headers: {
      accept: "application/vnd.github+json",
      "x-github-api-version": API_VERSION,
      "user-agent": "deploycast",
      authorization: `${scheme} ${token}`,
      ...(init.headers ?? {}),
    },
  });
  if (!res.ok) throw new GitHubError(res.status, path);
  return res;
}

/** Link ヘッダーをたどって全ページを取る（上限付き） */
export async function ghPaginate<T>(
  token: string,
  path: string,
  pick: (body: unknown) => T[],
  maxPages = 30,
): Promise<T[]> {
  const items: T[] = [];
  let next: string | null = path;
  for (let page = 0; next !== null && page < maxPages; page++) {
    const res = await ghFetch(token, next);
    items.push(...pick(await res.json()));
    const link = res.headers.get("link") ?? "";
    next = /<([^>]+)>;\s*rel="next"/.exec(link)?.[1] ?? null;
  }
  return items;
}

async function importPrivateKey(pem: string): Promise<CryptoKey> {
  const body = pem.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, "").replace(/\s+/g, "");
  return crypto.subtle.importKey(
    "pkcs8",
    fromBase64(body),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
}

export async function appJwt(cfg: GitHubAppConfig, now = Date.now()): Promise<string> {
  const enc = new TextEncoder();
  const b64 = (v: unknown) => toBase64Url(enc.encode(JSON.stringify(v)));
  const iat = Math.floor(now / 1000) - 60;
  const unsigned = `${b64({ alg: "RS256", typ: "JWT" })}.${b64({ iat, exp: iat + 540, iss: cfg.appId })}`;
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", await importPrivateKey(cfg.privateKey), enc.encode(unsigned));
  return `${unsigned}.${toBase64Url(new Uint8Array(sig))}`;
}

export async function installationToken(env: Env, installationId: number): Promise<string> {
  const cacheKey = `gh-inst-token:${installationId}`;
  const cached = await env.CACHE.get(cacheKey);
  if (cached !== null) return cached;
  const jwt = await appJwt(appConfig(env));
  const res = await ghFetch(jwt, `/app/installations/${installationId}/access_tokens`, { method: "POST" });
  const body = (await res.json()) as { token: string };
  // トークンの有効期限は1時間。余裕をみて50分でキャッシュを切る
  await env.CACHE.put(cacheKey, body.token, { expirationTtl: 50 * 60 });
  return body.token;
}

// ユーザー認可（ログイン） ---------------------------------------------------

export function authorizeUrl(cfg: GitHubAppConfig, redirectUri: string, state: string): string {
  const u = new URL("https://github.com/login/oauth/authorize");
  u.searchParams.set("client_id", cfg.clientId);
  u.searchParams.set("redirect_uri", redirectUri);
  u.searchParams.set("state", state);
  return u.toString();
}

export interface UserTokens {
  accessToken: string;
  refreshToken: string | null;
  refreshExpiresAt: string | null;
}

/** リフレッシュトークンが使えない（連携の解除・期限切れ・使い回し）。やり直しても直らない */
export class TokenRevokedError extends Error {}

async function tokenRequest(cfg: GitHubAppConfig, params: Record<string, string>): Promise<UserTokens> {
  const res = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json", "user-agent": "deploycast" },
    body: JSON.stringify({ client_id: cfg.clientId, client_secret: cfg.clientSecret, ...params }),
  });
  const body = (await res.json()) as {
    access_token?: string;
    refresh_token?: string;
    refresh_token_expires_in?: number;
    error?: string;
  };
  if (body.error === "bad_refresh_token") throw new TokenRevokedError("GitHub refresh token is no longer valid");
  if (!res.ok || body.access_token === undefined) throw new Error(`GitHub token exchange failed: ${body.error ?? res.status}`);
  return {
    accessToken: body.access_token,
    refreshToken: body.refresh_token ?? null,
    refreshExpiresAt:
      body.refresh_token_expires_in === undefined
        ? null
        : new Date(Date.now() + body.refresh_token_expires_in * 1000).toISOString(),
  };
}

export function exchangeCode(cfg: GitHubAppConfig, code: string, redirectUri: string): Promise<UserTokens> {
  return tokenRequest(cfg, { code, redirect_uri: redirectUri });
}

export function refreshUserToken(cfg: GitHubAppConfig, refreshToken: string): Promise<UserTokens> {
  return tokenRequest(cfg, { grant_type: "refresh_token", refresh_token: refreshToken });
}

export async function getUser(userToken: string): Promise<{ id: number; login: string }> {
  const body = (await (await ghFetch(userToken, "/user")).json()) as { id: number; login: string };
  return { id: body.id, login: body.login };
}

export interface AccessibleRepo {
  githubRepoId: number;
  fullName: string;
  isPrivate: boolean;
  installationId: number;
}

export interface UserInstallation {
  id: number;
  /** GitHub で「すべてのリポジトリ」を許可しているか（false：選んだリポジトリだけ） */
  allRepos: boolean;
}

/** ユーザーがアクセスできる、DeployCast の App のインストール先 */
export async function listUserInstallations(userToken: string): Promise<UserInstallation[]> {
  return ghPaginate(userToken, "/user/installations?per_page=100", (b) =>
    ((b as { installations: { id: number; repository_selection?: string }[] }).installations ?? []).map((i) => ({
      id: i.id,
      allRepos: i.repository_selection === "all",
    })),
  );
}

/** ユーザーが、DeployCast の App が入ったリポジトリのうちアクセスできるもの */
export async function listUserAccessibleRepos(userToken: string, installations?: UserInstallation[]): Promise<AccessibleRepo[]> {
  const repos: AccessibleRepo[] = [];
  for (const { id } of installations ?? (await listUserInstallations(userToken))) {
    repos.push(
      ...(await ghPaginate(userToken, `/user/installations/${id}/repositories?per_page=100`, (b) =>
        ((b as { repositories: { id: number; full_name: string; private?: boolean }[] }).repositories ?? []).map((r) => ({
          githubRepoId: r.id,
          fullName: r.full_name.toLowerCase(),
          isPrivate: r.private ?? true,
          installationId: id,
        })),
      )),
    );
  }
  return repos;
}

/**
 * GitHub の App のインストール画面。記録するリポジトリは DeployCast の画面（/repos/choose）で選ぶので、
 * ここへは「まだ App を入れていない」「許可するリポジトリを GitHub で変えたい」ときだけ案内する
 */
/** App を入れる先（自分・組織）を選ぶ GitHub の画面。組織に入れる・入れてもらう申請に使う（インストール済みの設定画面に直接は行かない） */
export function selectTargetUrl(env: Env): string {
  return `https://github.com/apps/${env.GITHUB_APP_SLUG}/installations/select_target`;
}

export function installUrl(env: Env): string {
  return `https://github.com/apps/${env.GITHUB_APP_SLUG}/installations/new`;
}

/** PR の変更ファイルのパス。呼び出し側でハッシュ化・分類に使い、パス自体は保存しない */
export async function listPullRequestFiles(token: string, fullName: string, number: number): Promise<string[]> {
  return ghPaginate(
    token,
    `/repos/${fullName}/pulls/${number}/files?per_page=100`,
    (b) => (b as { filename: string }[]).map((f) => f.filename),
    30,
  );
}

/**
 * GitHub の数字の ID から、いまのログイン名を引く（画面に出すときだけ。D1 には保存しない。ADR 0001・0021）。
 * KV に7日だけ覚えておく。引けなければ出さない
 */
export async function githubLogins(env: Env, installationId: number, ids: readonly number[]): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  let token: string | null = null;
  for (const id of ids.slice(0, 30)) {
    const key = `gh-login:${id}`;
    const cached = await env.CACHE.get(key);
    if (cached !== null) {
      out.set(id, cached);
      continue;
    }
    try {
      token ??= await installationToken(env, installationId);
      const login = ((await (await ghFetch(token, `/user/${id}`)).json()) as { login?: unknown }).login;
      if (typeof login === "string") {
        out.set(id, login);
        await env.CACHE.put(key, login, { expirationTtl: 7 * 24 * 3600 });
      }
    } catch (err) {
      console.error("login lookup failed", err instanceof Error ? err.message : err);
    }
  }
  return out;
}
