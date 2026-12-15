/**
 * 記録の抜け（ADR 0021）。共有のリポジトリで、DeployCast を使っていない人のコミットがどれだけあるか。
 * - 記録している：そのコミットが CLI のセッションに出てくる、または作成者がそのとき PC をつないでいた（送信用キーが有効だった）
 *   ただし、記録できないツール（Cursor など）の Co-Authored-By があってセッションに出てこないものは、PC をつないでいても記録していない
 * - 記録していない：上のどれでもない。AI ツールの Co-Authored-By があれば、AI を使ったのに記録が抜けている
 * 機能ごとの実績（feature_actuals）は記録できた分だけなので、研究ではこの表で「実績が欠けている機能」を見分ける
 */
import { all } from "../db.ts";

/**
 * コミットごとの判定。作成者が分からない（メールアドレスが GitHub のアカウントにつながっていない）ものは、記録していない側に数える。
 * connected：セッションに出てくる、または作成者がそのとき PC をつないでいた（画面の「記録していない人」はこちらで決める）
 * recorded：connected から、記録できないツールで作ったのにセッションに出てこないものを除いたもの（研究データの抜け）
 */
const COMMITS = `
  SELECT sha, author, tool, backfilled, at,
         (in_session OR key_active) AS connected,
         (in_session OR (key_active AND (tool IS NULL OR tool IN ('claude', 'codex')))) AS recorded
  FROM (
    SELECT r.sha, r.author_github_id AS author, r.coauthor_tool AS tool, r.backfilled,
      COALESCE(r.committed_at, r.pushed_at) AS at,
      EXISTS (SELECT 1 FROM session_commits sc JOIN sessions s ON s.id = sc.session_id WHERE s.project_id = r.project_id AND sc.sha = r.sha) AS in_session,
      EXISTS (SELECT 1 FROM users u JOIN api_keys k ON k.user_id = u.id AND k.scope = 'ingest'
               WHERE u.github_user_id = r.author_github_id
                 AND k.created_at <= COALESCE(r.committed_at, r.pushed_at)
                 AND (k.revoked_at IS NULL OR k.revoked_at > COALESCE(r.committed_at, r.pushed_at))) AS key_active
    FROM commit_refs r WHERE r.project_id = ?
  )`;

export async function recordFeatureCoverage(db: D1Database, projectId: string, now: string): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM feature_coverage WHERE project_id = ?").bind(projectId),
    db
      .prepare(
        `INSERT INTO feature_coverage (feature_id, project_id, commits, commits_unrecorded, commits_unrecorded_ai, commits_unknown_author, authors, authors_unrecorded, updated_at)
         SELECT l.feature_id, ?, COUNT(*),
                SUM(NOT c.recorded), SUM(NOT c.recorded AND c.tool IS NOT NULL), SUM(c.author IS NULL),
                COUNT(DISTINCT c.author), COUNT(DISTINCT CASE WHEN NOT c.recorded THEN c.author END), ?
           FROM (${COMMITS}) c
           JOIN commit_feature_links l ON l.project_id = ? AND l.sha = c.sha
          WHERE l.feature_id IS NOT NULL
          GROUP BY l.feature_id`,
      )
      .bind(projectId, now, projectId, projectId),
  ]);
}

export interface ProjectCoverage {
  /** 期間内にコミットした人（GitHub の数字の ID） */
  authors: number[];
  /** そのうち、記録していないコミットがある人 */
  unrecorded: number[];
  commits: number;
  commitsUnrecorded: number;
}

/** リポジトリ全体の記録の抜け（画面用）。since 以降のコミット */
export async function projectCoverage(db: D1Database, projectId: string, since: string): Promise<ProjectCoverage> {
  // PC をつないでいる人に、つなぐよう頼む案内は出さないので、connected で判定する
  const rows = await all<{ author: number | null; recorded: number }>(
    db,
    // 入れる前に取り込んだコミット（ADR 0027）は、画面の「記録していない人」に数えない
    `SELECT c.author, c.connected AS recorded FROM (${COMMITS}) c WHERE c.backfilled = 0 AND c.at >= ?`,
    projectId,
    since,
  );
  const authors = new Set<number>();
  const unrecorded = new Set<number>();
  let commitsUnrecorded = 0;
  for (const r of rows) {
    if (r.author !== null) authors.add(r.author);
    if (r.recorded === 0) {
      commitsUnrecorded++;
      if (r.author !== null) unrecorded.add(r.author);
    }
  }
  // 記録しているコミットもある人は「記録している」とみなす（PC を途中からつないだ人）
  const recordedAuthors = new Set(rows.filter((r) => r.recorded === 1 && r.author !== null).map((r) => r.author as number));
  return {
    authors: [...authors],
    unrecorded: [...unrecorded].filter((a) => !recordedAuthors.has(a)),
    commits: rows.length,
    commitsUnrecorded,
  };
}
