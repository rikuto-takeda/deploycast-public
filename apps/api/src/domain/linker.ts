/**
 * セッションとタスク（Issue / PR）の紐付け（要件定義書 §4.1.3）。
 * 優先順位：明示（MCP、フェーズ4）＞ ブランチ名 ＞ コミット ＞ 時間の重なりによる推定。
 * 手動（manual）と明示（explicit）の紐付けは上書きしない。
 */
import { issueNumberFromBranch } from "@deploycast/shared";
import { all, first, jsonArray, run } from "../db.ts";

type Method = "explicit" | "branch" | "commit" | "inferred" | "manual";
type Confidence = "high" | "medium" | "low";

interface Link {
  issueNumber: number | null;
  prNumber: number | null;
  method: Method;
  confidence: Confidence;
}

interface SessionRow {
  id: string;
  project_id: string | null;
  branch: string | null;
  started_at: string;
  ended_at: string | null;
  github_user_id: number;
}

export async function linkSession(db: D1Database, sessionId: string, now: string): Promise<Link | null> {
  const s = await first<SessionRow>(
    db,
    `SELECT s.id, s.project_id, s.branch, s.started_at, s.ended_at, u.github_user_id
       FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?`,
    sessionId,
  );
  if (s === null || s.project_id === null) return null;

  const existing = await first<{ method: Method }>(db, "SELECT method FROM session_links WHERE session_id = ?", sessionId);
  if (existing !== null && (existing.method === "manual" || existing.method === "explicit")) return null;

  const link = (await byBranch(db, s.project_id, s.branch)) ?? (await byCommit(db, s.project_id, sessionId)) ?? (await byOverlap(db, s));
  if (link === null) return null;

  await run(
    db,
    `INSERT INTO session_links (session_id, project_id, issue_number, pr_number, method, confidence, linked_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (session_id) DO UPDATE SET project_id = excluded.project_id, issue_number = excluded.issue_number,
       pr_number = excluded.pr_number, method = excluded.method, confidence = excluded.confidence, linked_at = excluded.linked_at
     WHERE session_links.method NOT IN ('manual', 'explicit')`,
    sessionId,
    s.project_id,
    link.issueNumber,
    link.prNumber,
    link.method,
    link.confidence,
    now,
  );
  return link;
}

async function byBranch(db: D1Database, projectId: string, branch: string | null): Promise<Link | null> {
  if (branch === null) return null;

  // ブランチ名に番号がある：Issue か PR か（番号空間は共通）を確かめる
  const n = issueNumberFromBranch(branch);
  if (n !== null) {
    const pr = await first<{ closes_issues: string }>(
      db,
      "SELECT closes_issues FROM pull_requests WHERE project_id = ? AND number = ?",
      projectId,
      n,
    );
    if (pr !== null) return { issueNumber: jsonArray(pr.closes_issues)[0] ?? null, prNumber: n, method: "branch", confidence: "high" };
    // Issue がまだ取り込まれていなくても、番号で紐付けておく（後から届いた Issue と結合できる）
    const prForBranch = await prByHead(db, projectId, branch);
    return { issueNumber: n, prNumber: prForBranch?.number ?? null, method: "branch", confidence: "high" };
  }

  // 番号はないが、同じブランチから PR が出ている
  const pr = await prByHead(db, projectId, branch);
  if (pr !== null) {
    return { issueNumber: jsonArray(pr.closes_issues)[0] ?? null, prNumber: pr.number, method: "branch", confidence: "high" };
  }
  return null;
}

function prByHead(db: D1Database, projectId: string, branch: string) {
  return first<{ number: number; closes_issues: string }>(
    db,
    `SELECT number, closes_issues FROM pull_requests WHERE project_id = ? AND head_ref = ?
     ORDER BY opened_at DESC LIMIT 1`,
    projectId,
    branch,
  );
}

async function byCommit(db: D1Database, projectId: string, sessionId: string): Promise<Link | null> {
  const refs = await all<{ closes_issues: string; mentions_issues: string }>(
    db,
    `SELECT r.closes_issues, r.mentions_issues FROM session_commits c
       JOIN commit_refs r ON r.sha = c.sha AND r.project_id = ?
      WHERE c.session_id = ?`,
    projectId,
    sessionId,
  );
  const closes = refs.flatMap((r) => jsonArray(r.closes_issues));
  const mentions = refs.flatMap((r) => jsonArray(r.mentions_issues));
  const issue = closes[0] ?? mentions[0];
  if (issue === undefined) return null;
  return { issueNumber: issue, prNumber: null, method: "commit", confidence: "medium" };
}

/** セッションの時間に開いていた、本人が作った PR がちょうど1つだけなら、それと推定する */
async function byOverlap(db: D1Database, s: SessionRow): Promise<Link | null> {
  const end = s.ended_at ?? s.started_at;
  const candidates = await all<{ number: number; closes_issues: string }>(
    db,
    `SELECT number, closes_issues FROM pull_requests
      WHERE project_id = ? AND author_github_id = ? AND opened_at <= ?
        AND (closed_at IS NULL OR closed_at >= ?)
      LIMIT 2`,
    s.project_id,
    s.github_user_id,
    end,
    s.started_at,
  );
  const only = candidates.length === 1 ? candidates[0] : undefined;
  if (only === undefined) return null;
  return { issueNumber: jsonArray(only.closes_issues)[0] ?? null, prNumber: only.number, method: "inferred", confidence: "low" };
}

/** PR・push が届いたとき、関係しそうなセッションだけを紐付け直す */
export async function relinkByBranch(db: D1Database, projectId: string, branch: string, now: string): Promise<void> {
  const ids = await all<{ id: string }>(
    db,
    "SELECT id FROM sessions WHERE project_id = ? AND branch = ? ORDER BY started_at DESC LIMIT 100",
    projectId,
    branch,
  );
  for (const { id } of ids) await linkSession(db, id, now);
}

export async function relinkByCommits(db: D1Database, projectId: string, shas: readonly string[], now: string): Promise<void> {
  if (shas.length === 0) return;
  const ids = await all<{ id: string }>(
    db,
    `SELECT DISTINCT c.session_id AS id FROM session_commits c JOIN sessions s ON s.id = c.session_id
      WHERE s.project_id = ? AND c.sha IN (SELECT value FROM json_each(?)) LIMIT 100`,
    projectId,
    JSON.stringify(shas),
  );
  for (const { id } of ids) await linkSession(db, id, now);
}
