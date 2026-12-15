/**
 * CLI が拾えなかったセッションのコミットを、GitHub に push されたコミットから補う（ADR 0030 §3）。
 * どのセッションにもつながっていないコミットのうち、次をすべて満たすものを、そのセッションのコミットにする。
 * - 作成者（GitHub の数字の ID）がセッションの持ち主。作成者が分からなければ push した人が持ち主。
 *   どちらも分からない（push した人を残す前のコミット）ときは、そのコミットの時間にセッションがあったのが持ち主1人だけのとき
 * - そのセッションのツールの Co-Authored-By がある（claude → Claude Code、codex → Codex）
 * - そのセッションのプロンプトの時間（最初のプロンプトの開始〜最後のプロンプトの終わり＋5分）に作られた
 * 当てはまるセッションがいくつもあれば、コミットの直前にプロンプトを始めたセッションにする。
 * push のときと、毎日の記録のときに呼ぶ。CLI があとから同じコミットを送ってきたら、CLI のほうを使う（sessions.ts）
 */
import { all } from "../db.ts";

const CANDIDATES = `
  SELECT r.sha, s.id AS session_id, s.user_id,
         (r.author_github_id IS NULL AND r.pusher_github_id IS NULL) AS unknown_person,
         (SELECT MAX(t.started_at) FROM session_turns t WHERE t.session_id = s.id AND t.started_at <= r.committed_at) AS prior
    FROM commit_refs r
    JOIN sessions s ON s.project_id = r.project_id
    JOIN users u ON u.id = s.user_id
   WHERE (u.github_user_id = r.author_github_id OR (r.author_github_id IS NULL AND (r.pusher_github_id IS NULL OR r.pusher_github_id = u.github_user_id)))
     AND r.project_id = ?
     AND r.committed_at IS NOT NULL
     AND ((r.coauthor_tool = 'claude' AND s.tool_name = 'claude-code') OR (r.coauthor_tool = 'codex' AND s.tool_name = 'codex'))
     AND NOT EXISTS (SELECT 1 FROM session_commits c JOIN sessions x ON x.id = c.session_id WHERE x.project_id = r.project_id AND c.sha = r.sha)
     AND r.committed_at >= (SELECT MIN(t.started_at) FROM session_turns t WHERE t.session_id = s.id)
     AND r.committed_at <= (SELECT strftime('%Y-%m-%dT%H:%M:%fZ', MAX(COALESCE(t.ended_at, t.last_event_at, t.started_at)), '+5 minutes')
                              FROM session_turns t WHERE t.session_id = s.id)`;

/** 補ったコミットの数を返す */
export async function inferSessionCommits(db: D1Database, projectId: string): Promise<number> {
  const rows = await all<{ sha: string; session_id: string; user_id: string; unknown_person: number; prior: string | null }>(db, CANDIDATES, projectId);
  // 作った人が分からないコミットは、その時間にセッションがあったのが1人だけのときだけ補う
  const people = new Map<string, Set<string>>();
  for (const r of rows) people.set(r.sha, (people.get(r.sha) ?? new Set()).add(r.user_id));
  const best = new Map<string, { sessionId: string; prior: string }>();
  for (const r of rows) {
    if (r.unknown_person === 1 && (people.get(r.sha)?.size ?? 0) > 1) continue;
    const prior = r.prior ?? "";
    const b = best.get(r.sha);
    if (b === undefined || prior > b.prior || (prior === b.prior && r.session_id < b.sessionId)) best.set(r.sha, { sessionId: r.session_id, prior });
  }
  if (best.size === 0) return 0;
  await db
    .prepare("INSERT OR IGNORE INTO session_commits (session_id, sha, source) SELECT j.value->>'s', j.value->>'c', 'inferred' FROM json_each(?) j")
    .bind(JSON.stringify([...best].map(([sha, b]) => ({ s: b.sessionId, c: sha }))))
    .run();
  return best.size;
}
