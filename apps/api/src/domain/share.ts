/**
 * 閲覧専用の共有リンク（要件定義書 §4.4。フェーズ3）。
 * - リンクを知っている人は、ログインなしでそのプロジェクトの進み具合を見られる。操作はできない
 * - 金額を隠すリンクも作れる（進み具合だけを見せる）
 * - 失効したリンクは、ないものとして 404 を返す。サーバーにはハッシュと、発行した人が見直すための暗号化した値だけを置く
 */
import { all, first, run } from "../db.ts";
import { decrypt, encrypt, newId, randomToken, sha256Hex } from "../lib/crypto.ts";

/** 1つのプロジェクトで有効にしておけるリンクの数 */
export const MAX_ACTIVE_LINKS = 10;

export interface ShareLink {
  id: string;
  token: string | null;
  hideCost: boolean;
  createdAt: string;
  lastViewedAt: string | null;
}

export async function createShareLink(env: Env, projectId: string, userId: string, hideCost: boolean, now: string): Promise<string | null> {
  const active = await first<{ n: number }>(env.DB, "SELECT COUNT(*) AS n FROM share_links WHERE project_id = ? AND revoked_at IS NULL", projectId);
  if ((active?.n ?? 0) >= MAX_ACTIVE_LINKS) return null;
  const token = randomToken(24);
  await run(
    env.DB,
    "INSERT INTO share_links (id, project_id, created_by, token_hash, token_enc, hide_cost, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    newId(),
    projectId,
    userId,
    await sha256Hex(token),
    await encrypt(env.ENCRYPTION_KEY, token),
    hideCost ? 1 : 0,
    now,
  );
  return token;
}

export async function listShareLinks(env: Env, projectId: string): Promise<ShareLink[]> {
  const rows = await all<{ id: string; token_enc: string; hide_cost: number; created_at: string; last_viewed_at: string | null }>(
    env.DB,
    "SELECT id, token_enc, hide_cost, created_at, last_viewed_at FROM share_links WHERE project_id = ? AND revoked_at IS NULL ORDER BY created_at DESC",
    projectId,
  );
  return Promise.all(
    rows.map(async (r) => ({
      id: r.id,
      token: await decrypt(env.ENCRYPTION_KEY, r.token_enc).catch(() => null),
      hideCost: r.hide_cost === 1,
      createdAt: r.created_at,
      lastViewedAt: r.last_viewed_at,
    })),
  );
}

export async function revokeShareLink(env: Env, projectId: string, linkId: string, now: string): Promise<void> {
  await run(env.DB, "UPDATE share_links SET revoked_at = ? WHERE id = ? AND project_id = ? AND revoked_at IS NULL", now, linkId, projectId);
}

/** リンクから、見せるプロジェクトを探す。失効・削除・形の違うものは null */
export async function findShared(
  env: Env,
  token: string,
  now: string,
): Promise<{ linkId: string; hideCost: boolean; project: { id: string; full_name: string; installation_id: number }; ownerId: string } | null> {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
  const row = await first<{ id: string; hide_cost: number; created_by: string; pid: string; full_name: string; installation_id: number }>(
    env.DB,
    `SELECT l.id, l.hide_cost, l.created_by, p.id AS pid, p.full_name, p.installation_id
       FROM share_links l JOIN projects p ON p.id = l.project_id
      WHERE l.token_hash = ? AND l.revoked_at IS NULL AND p.removed_at IS NULL`,
    await sha256Hex(token),
  );
  if (row === null) return null;
  await run(env.DB, "UPDATE share_links SET last_viewed_at = ? WHERE id = ?", now, row.id);
  return { linkId: row.id, hideCost: row.hide_cost === 1, project: { id: row.pid, full_name: row.full_name, installation_id: row.installation_id }, ownerId: row.created_by };
}
