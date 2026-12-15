/**
 * ユーザーがアクセスできるリポジトリの確認と、セッションの照合（要件定義書 §4.1.6、ADR 0006）。
 * - GitHub 上でアクセスできるリポジトリだけを、そのユーザーのセッションの集計先にする
 * - 照合はユーザーごとの鍵による HMAC。旧名（名前変更前）の HMAC も残す
 * - 照合できたら、それまで「未登録リポジトリ」だったセッションも取り込み、紐付ける
 */
import { repoHmac } from "@deploycast/shared";
import { all, first, run } from "../db.ts";
import { type AccessibleRepo, appConfig, listUserAccessibleRepos, listUserInstallations, refreshUserToken, TokenRevokedError } from "../github/client.ts";
import type { Job } from "../queue/messages.ts";
import { addProject, ensureInstallation } from "./github-events.ts";
import { decrypt, encrypt } from "../lib/crypto.ts";
import { linkSession } from "./linker.ts";

export async function userRepoKey(env: Env, userId: string): Promise<string | null> {
  const u = await first<{ repo_key_enc: string }>(env.DB, "SELECT repo_key_enc FROM users WHERE id = ?", userId);
  return u === null ? null : decrypt(env.ENCRYPTION_KEY, u.repo_key_enc);
}

/** 保存済みのリフレッシュトークンから、ユーザーのアクセストークンを得る（リフレッシュトークンは毎回入れ替わる）。期限が切れていれば null */
export async function userAccessToken(env: Env, userId: string): Promise<string | null> {
  const u = await first<{ gh_refresh_token_enc: string | null; gh_refresh_expires_at: string | null }>(
    env.DB,
    "SELECT gh_refresh_token_enc, gh_refresh_expires_at FROM users WHERE id = ?",
    userId,
  );
  if (u?.gh_refresh_token_enc == null) return null;
  if (u.gh_refresh_expires_at !== null && Date.parse(u.gh_refresh_expires_at) <= Date.now()) return null;
  const tokens = await refreshUserToken(appConfig(env), await decrypt(env.ENCRYPTION_KEY, u.gh_refresh_token_enc));
  await saveRefreshToken(env, userId, tokens.refreshToken, tokens.refreshExpiresAt);
  return tokens.accessToken;
}

export async function saveRefreshToken(
  env: Env,
  userId: string,
  refreshToken: string | null,
  expiresAt: string | null,
): Promise<void> {
  await run(
    env.DB,
    "UPDATE users SET gh_refresh_token_enc = ?, gh_refresh_expires_at = ? WHERE id = ?",
    refreshToken === null ? null : await encrypt(env.ENCRYPTION_KEY, refreshToken),
    expiresAt,
    userId,
  );
}

/**
 * アクセスできるリポジトリを取り直し、HMAC の表を作り直す。
 * accessToken を渡さなければ、保存済みのリフレッシュトークンを使う。
 * GitHub 側で「すべてのリポジトリ」を許可しているなら、PC で AI の開発を始めた（未登録のセッションが届いた）リポジトリを、
 * 記録するリポジトリに自動で足す（ADR 0031）。一度でも登録して外したリポジトリは足さない。
 * 要件定義書の読み込みは、ここでは始めない（そのリポジトリのセッションが届いたときに始める。afterSession）
 * GitHub の連携が切れていて確かめられないときは、見られるリポジトリを空にする（次のログインで作り直す）
 */
export async function syncUserAccess(env: Env, userId: string, now: string, accessToken?: string): Promise<void> {
  const token = accessToken ?? (await storedAccessToken(env, userId));
  const key = await userRepoKey(env, userId);
  if (key === null) return;
  if (token === null) {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM user_repo_access WHERE user_id = ?").bind(userId),
      env.DB.prepare("UPDATE users SET access_synced_at = ? WHERE id = ?").bind(now, userId),
    ]);
    return;
  }

  const installations = await listUserInstallations(token);
  const repos = await listUserAccessibleRepos(token, installations);
  await addStartedRepos(env, userId, key, repos, new Set(installations.filter((i) => i.allRepos).map((i) => i.id)), now);
  const projects = await all<{ id: string; github_repo_id: number }>(
    env.DB,
    "SELECT id, github_repo_id FROM projects WHERE removed_at IS NULL AND github_repo_id IN (SELECT value FROM json_each(?))",
    JSON.stringify(repos.map((r) => r.githubRepoId)),
  );
  const rows: { hmac: string; projectId: string }[] = [];
  for (const p of projects) {
    const names = await all<{ full_name: string }>(
      env.DB,
      "SELECT full_name FROM projects WHERE id = ? UNION SELECT full_name FROM repo_aliases WHERE project_id = ?",
      p.id,
      p.id,
    );
    for (const { full_name } of names) {
      rows.push({ hmac: await repoHmac(key, `github.com/${full_name}`), projectId: p.id });
    }
  }

  await env.DB.batch([
    env.DB.prepare("DELETE FROM user_repo_access WHERE user_id = ?").bind(userId),
    env.DB.prepare(
      `INSERT OR REPLACE INTO user_repo_access (user_id, repo_hmac, project_id, checked_at)
       SELECT ?, j.value->>'hmac', j.value->>'projectId', ? FROM json_each(?) j`,
    ).bind(userId, now, JSON.stringify(rows)),
    env.DB.prepare("UPDATE users SET access_synced_at = ? WHERE id = ?").bind(now, userId),
  ]);
  await attachUnmatchedSessions(env.DB, userId, now);
}

async function storedAccessToken(env: Env, userId: string): Promise<string | null> {
  try {
    return await userAccessToken(env, userId);
  } catch (err) {
    if (err instanceof TokenRevokedError) return null;
    throw err;
  }
}

/** 確認してから1日近く経ったユーザーの、アクセスの確認を予約する（毎日の Cron。GitHub で外された人が見続けないように） */
export async function scheduleAccessChecks(env: Env, now: string): Promise<number> {
  const before = new Date(Date.parse(now) - ACCESS_RECHECK_SECONDS * 1000).toISOString();
  const users = await all<{ id: string }>(
    env.DB,
    `SELECT id FROM users WHERE withdrawn_at IS NULL AND (access_synced_at IS NULL OR access_synced_at < ?)
       AND EXISTS (SELECT 1 FROM user_repo_access a WHERE a.user_id = users.id)`,
    before,
  );
  for (let i = 0; i < users.length; i += 100) {
    const jobs: Job[] = users.slice(i, i + 100).map((u) => ({ type: "sync_access", userId: u.id }));
    await env.JOBS.sendBatch(jobs.map((body) => ({ body })));
  }
  return users.length;
}

/** Cron の実行時刻が少しずれても毎日確認できるよう、24時間より短くする */
const ACCESS_RECHECK_SECONDS = 20 * 3600;

/**
 * 「すべてのリポジトリ」を許可したインストールから見えるリポジトリのうち、まだ一度も登録していないもので、
 * このユーザーの未登録のセッション（PC で AI の開発を始めた）があるものを、記録するリポジトリにする（ADR 0031）
 */
async function addStartedRepos(env: Env, userId: string, key: string, repos: AccessibleRepo[], allRepoInstallations: ReadonlySet<number>, now: string): Promise<void> {
  const candidates = repos.filter((r) => allRepoInstallations.has(r.installationId));
  if (candidates.length === 0) return;
  const unmatched = new Set(
    (await all<{ repo_hmac: string }>(env.DB, "SELECT DISTINCT repo_hmac FROM sessions WHERE user_id = ? AND project_id IS NULL AND repo_hmac IS NOT NULL", userId)).map(
      (r) => r.repo_hmac,
    ),
  );
  if (unmatched.size === 0) return;
  const known = new Set(
    (
      await all<{ github_repo_id: number }>(
        env.DB,
        "SELECT github_repo_id FROM projects WHERE github_repo_id IN (SELECT value FROM json_each(?))",
        JSON.stringify(candidates.map((r) => r.githubRepoId)),
      )
    ).map((p) => p.github_repo_id),
  );
  for (const repo of candidates) {
    if (known.has(repo.githubRepoId)) continue;
    if (!unmatched.has(await repoHmac(key, `github.com/${repo.fullName}`))) continue;
    await ensureInstallation(env.DB, repo.installationId, null, null, now);
    await addProject(env, repo, now);
  }
}

/** 未登録リポジトリのセッションを、照合できたプロジェクトに取り込んで紐付ける */
export async function attachUnmatchedSessions(db: D1Database, userId: string, now: string): Promise<void> {
  const attached = await all<{ id: string }>(
    db,
    `UPDATE sessions SET project_id = (
        SELECT a.project_id FROM user_repo_access a WHERE a.user_id = sessions.user_id AND a.repo_hmac = sessions.repo_hmac)
      WHERE user_id = ? AND project_id IS NULL AND repo_hmac IS NOT NULL
        AND EXISTS (SELECT 1 FROM user_repo_access a WHERE a.user_id = sessions.user_id AND a.repo_hmac = sessions.repo_hmac)
      RETURNING id`,
    userId,
  );
  for (const { id } of attached.slice(0, 200)) await linkSession(db, id, now);
  // リポジトリ全体の行数も、照合できたらプロジェクトに入れる（ADR 0010）
  await run(
    db,
    `UPDATE repo_snapshots SET project_id = (
        SELECT a.project_id FROM user_repo_access a WHERE a.user_id = repo_snapshots.user_id AND a.repo_hmac = repo_snapshots.repo_hmac)
      WHERE user_id = ? AND project_id IS NULL
        AND EXISTS (SELECT 1 FROM user_repo_access a WHERE a.user_id = repo_snapshots.user_id AND a.repo_hmac = repo_snapshots.repo_hmac)`,
    userId,
  );
}

/** 未登録の HMAC が届いたとき、前回の確認から時間が経っていれば確認し直す */
export async function shouldResync(db: D1Database, userId: string, now: string, minIntervalSeconds = 600): Promise<boolean> {
  const u = await first<{ access_synced_at: string | null }>(db, "SELECT access_synced_at FROM users WHERE id = ?", userId);
  if (u === null) return false;
  return u.access_synced_at === null || Date.parse(now) - Date.parse(u.access_synced_at) > minIntervalSeconds * 1000;
}

export interface RepoChoice {
  githubRepoId: number;
  fullName: string;
  isPrivate: boolean;
  /** 記録しているか（DeployCast にプロジェクトとしてある） */
  chosen: boolean;
}

/** 記録するリポジトリを選ぶ画面の一覧：App から見えて、ユーザーがアクセスできるリポジトリ */
export async function repoChoices(db: D1Database, repos: AccessibleRepo[]): Promise<RepoChoice[]> {
  const active = new Set(
    (
      await all<{ github_repo_id: number }>(
        db,
        "SELECT github_repo_id FROM projects WHERE removed_at IS NULL AND github_repo_id IN (SELECT value FROM json_each(?))",
        JSON.stringify(repos.map((r) => r.githubRepoId)),
      )
    ).map((p) => p.github_repo_id),
  );
  const seen = new Set<number>();
  return repos
    .filter((r) => !seen.has(r.githubRepoId) && seen.add(r.githubRepoId))
    .map((r) => ({ githubRepoId: r.githubRepoId, fullName: r.fullName, isPrivate: r.isPrivate, chosen: active.has(r.githubRepoId) }))
    .sort((a, b) => a.fullName.localeCompare(b.fullName));
}

/**
 * 記録するリポジトリを保存する。選んだものはプロジェクトにし（既存の Issue・PR の取り込みも予約する）、
 * 外したものは外す（removed_at。それまでの記録は消さない）。選べるのは、ユーザーが GitHub 上でアクセスできるものだけ。
 * 記録はリポジトリごと：同じリポジトリを使う人が1人でも選んでいれば、全員に記録される
 */
export async function saveRepoChoices(
  env: Env,
  userId: string,
  accessToken: string,
  selected: ReadonlySet<number>,
  now: string,
): Promise<{ chosen: number }> {
  const repos = await listUserAccessibleRepos(accessToken);
  const choices = await repoChoices(env.DB, repos);
  const byId = new Map(repos.map((r) => [r.githubRepoId, r]));
  for (const c of choices) {
    const repo = byId.get(c.githubRepoId);
    if (repo === undefined) continue;
    if (selected.has(c.githubRepoId) && !c.chosen) {
      await ensureInstallation(env.DB, repo.installationId, null, null, now);
      await addProject(env, repo, now);
    } else if (!selected.has(c.githubRepoId) && c.chosen) {
      await run(env.DB, "UPDATE projects SET removed_at = ? WHERE github_repo_id = ? AND removed_at IS NULL", now, c.githubRepoId);
    }
  }
  await syncUserAccess(env, userId, now, accessToken);
  return { chosen: choices.filter((c) => selected.has(c.githubRepoId)).length };
}

/** つないでいる PC の数（有効な送信用キー） */
export async function connectedDevices(db: D1Database, userId: string): Promise<number> {
  return (
    (await first<{ n: number }>(db, "SELECT COUNT(*) AS n FROM api_keys WHERE user_id = ? AND revoked_at IS NULL AND scope = 'ingest'", userId))?.n ?? 0
  );
}
