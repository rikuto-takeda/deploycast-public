/**
 * 自動更新のない古い CLI を使っている PC を見つけ、1回だけの更新を案内する（ADR 0033 §5）。
 * 0.1.6 までの CLI は自分で新しい版を取りに行けない。サーバーから利用者の PC のコードを書き換える経路は作らない（作れば裏口になる）ので、
 * 本人に `npx deploycast@latest init` を1回だけ実行してもらう。案内は、運営者が一人ずつ連絡しなくても届くところに出す
 * （ダッシュボード・週次サマリー・作業を始めたときにエージェントに見せる機能の一覧）
 */
import { needsManualCliUpdate } from "@deploycast/shared";
import { all } from "../db.ts";

export const CLI_UPDATE_COMMAND = "npx deploycast@latest init";

/** 機能の一覧の先頭に足す行（古い CLI は名前を60文字で切るので、それより短くする。番号 0 は機能にない） */
export const CLI_UPDATE_TASK = { number: 0, name: `記録ツールを更新：ターミナルで ${CLI_UPDATE_COMMAND} を1回`, state: "要更新" } as const;

const RECENT_MS = 14 * 86_400_000;

/**
 * 本人の PC（鍵の名前＝ホスト名）ごとに、最近（14日）いちばん最後に届いたセッションの版を見て、古い PC があるか。
 * device を渡すと、その PC だけを見る。版を送ってこない CLI（0.1.6 まで）も古い。最近のセッションがなければ false。
 * init のたびに鍵は作り直されるが PC の名前は同じなので、更新したあとは、更新前のセッションが残っていても出さない
 */
export async function usesOldCli(db: D1Database, userId: string, now: string, device?: string): Promise<boolean> {
  const since = new Date(Date.parse(now) - RECENT_MS).toISOString();
  const rows = await all<{ cli_version: string | null }>(
    db,
    // SQLite では、MAX と一緒に選んだ列は、その最大の行の値になる
    `SELECT k.device_name, s.cli_version, MAX(s.received_at) AS last
       FROM sessions s JOIN api_keys k ON k.id = s.api_key_id
      WHERE s.user_id = ? AND s.started_at >= ? ${device === undefined ? "" : "AND k.device_name = ?"}
      GROUP BY k.device_name`,
    ...(device === undefined ? [userId, since] : [userId, since, device]),
  );
  return rows.some((r) => needsManualCliUpdate(r.cli_version));
}
