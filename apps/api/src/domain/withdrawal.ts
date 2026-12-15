/**
 * 退会（ADR 0017）。
 *
 * - 退会したら、PC のキーを無効にし、ログインの状態と GitHub のトークンを消す。90 日の猶予の間は取り消せる
 * - 90 日たったら、本人を特定する情報（GitHub のログイン名・ID・トークン、照合用の鍵、設定、アクセスの記録、PC の名前）だけを消す
 * - 研究用のデータ（セッションなどの記録、アンケート、時給、リポジトリのデータ）は残す
 */
import { all, first, run } from "../db.ts";

export const WITHDRAWAL_GRACE_DAYS = 90;

export interface Withdrawal {
  withdrawnAt: string;
  purgeAfter: string;
}

/** 退会の手続き中なら、その日時。手続き中でなければ null */
export async function pendingWithdrawal(db: D1Database, userId: string): Promise<Withdrawal | null> {
  const row = await first<{ withdrawn_at: string | null; purge_after: string | null }>(
    db,
    "SELECT withdrawn_at, purge_after FROM users WHERE id = ? AND purged_at IS NULL",
    userId,
  );
  return row?.withdrawn_at == null || row.purge_after == null ? null : { withdrawnAt: row.withdrawn_at, purgeAfter: row.purge_after };
}

export async function withdraw(db: D1Database, userId: string, now: string): Promise<Withdrawal> {
  const purgeAfter = new Date(Date.parse(now) + WITHDRAWAL_GRACE_DAYS * 86_400_000).toISOString();
  await db.batch([
    db.prepare("UPDATE users SET withdrawn_at = ?, purge_after = ?, gh_refresh_token_enc = NULL, gh_refresh_expires_at = NULL WHERE id = ?").bind(now, purgeAfter, userId),
    db.prepare("UPDATE api_keys SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL").bind(now, userId),
    db.prepare("DELETE FROM web_sessions WHERE user_id = ?").bind(userId),
  ]);
  return { withdrawnAt: now, purgeAfter };
}

/** 猶予の間に取り消す。PC のキーは無効のまま（つなぎ直してもらう） */
export async function restore(db: D1Database, userId: string): Promise<void> {
  await run(db, "UPDATE users SET withdrawn_at = NULL, purge_after = NULL WHERE id = ? AND purged_at IS NULL", userId);
}

/** 猶予が過ぎた退会者の、本人を特定する情報を消す。消した人数を返す */
export async function purgeWithdrawn(db: D1Database, now: string): Promise<number> {
  const due = await all<{ id: string }>(db, "SELECT id FROM users WHERE purged_at IS NULL AND purge_after IS NOT NULL AND purge_after <= ?", now);
  for (const { id } of due) {
    // GitHub の ID は一意の制約があるので、使われない負の値に置き換える（同じ人がまた登録すると、新しいアカウントになる）
    const placeholderId = -Math.floor(1_000_000_000 + Math.random() * 8_000_000_000_000);
    await db.batch([
      db
        .prepare(
          `UPDATE users SET github_login = '', github_user_id = ?, repo_key_enc = '', gh_refresh_token_enc = NULL, gh_refresh_expires_at = NULL,
             access_synced_at = NULL, settings = '{}', purged_at = ? WHERE id = ?`,
        )
        .bind(placeholderId, now, id),
      db.prepare("DELETE FROM web_sessions WHERE user_id = ?").bind(id),
      db.prepare("DELETE FROM user_repo_access WHERE user_id = ?").bind(id),
      // 問い合わせは研究に使わないので消す（要件定義書 §4.6）
      db.prepare("DELETE FROM inquiries WHERE user_id = ?").bind(id),
      db.prepare("DELETE FROM device_codes WHERE user_id = ?").bind(id),
      db.prepare("UPDATE api_keys SET device_name = '', revoked_at = COALESCE(revoked_at, ?) WHERE user_id = ?").bind(now, id),
    ]);
  }
  return due.length;
}
