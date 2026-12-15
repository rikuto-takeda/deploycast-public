/**
 * PR が閉じたときに、規模の実績と人の作業を取り込む（ADR 0010 §1・§2）。キューから動く。
 * - ファイル一覧（最大3000）から、ロックファイルなどを除いた言語ごとの実質の行数
 * - コミット一覧（最大250）から、コミットごとの時刻・行数・作成者・出どころ（AI のセッション／AI との共同作成／人だけ）
 * ファイルパスとコミットメッセージはその場で捨て、保存しない。
 */
import { classifySize, langLinesOf, LINES_RULES_VERSION } from "@deploycast/shared";
import { all, first, run } from "../db.ts";
import { ghFetch, ghPaginate, installationToken } from "../github/client.ts";

/** ファイル一覧の上限（GitHub の仕様）。これに届いたら切れているとみなす */
const MAX_PR_FILES = 3000;
/** 行数を取りに行くコミットの上限（1つの PR で GitHub を呼ぶ回数を抑える） */
const MAX_COMMIT_DETAILS = 100;

/** コミットメッセージの Co-Authored-By から、AI ツールを判定する。メッセージは保存しない */
export function coauthorTool(message: string): string | null {
  for (const line of message.split(/\r?\n/)) {
    const m = /^\s*co-authored-by:\s*(.+)$/i.exec(line);
    if (m === null) continue;
    const who = (m[1] ?? "").toLowerCase();
    if (/claude|anthropic/.test(who)) return "claude";
    if (/codex|openai|chatgpt/.test(who)) return "codex";
    if (/copilot/.test(who)) return "copilot";
    if (/cursor/.test(who)) return "cursor";
    if (/gemini|google-labs/.test(who)) return "gemini";
  }
  return null;
}

interface FileItem {
  filename: string;
  additions: number;
  deletions: number;
}

interface CommitItem {
  sha: string;
  commit: { message: string; author?: { date?: string } | null; committer?: { date?: string } | null };
  author?: { id?: number } | null;
}

export async function importPrDetails(env: Env, projectId: string, number: number): Promise<void> {
  const p = await first<{ full_name: string; installation_id: number }>(
    env.DB,
    "SELECT full_name, installation_id FROM projects WHERE id = ? AND removed_at IS NULL",
    projectId,
  );
  if (p === null) return;
  const token = await installationToken(env, p.installation_id);

  // 1. 言語ごとの実質の行数 -----------------------------------------------------------
  const files = await ghPaginate<FileItem>(
    token,
    `/repos/${p.full_name}/pulls/${number}/files?per_page=100`,
    (b) => (b as FileItem[]).map((f) => ({ filename: f.filename, additions: f.additions, deletions: f.deletions })),
    30,
  );
  const langs = langLinesOf(files);
  const effective = langs.reduce((a, l) => ({ add: a.add + l.additions, del: a.del + l.deletions, files: a.files + l.files }), { add: 0, del: 0, files: 0 });
  const statements: D1PreparedStatement[] = [
    env.DB.prepare("DELETE FROM pr_lang_lines WHERE project_id = ? AND pr_number = ?").bind(projectId, number),
    ...langs.map((l) =>
      env.DB.prepare(
        "INSERT INTO pr_lang_lines (project_id, pr_number, language, additions, deletions, files, rules_version) VALUES (?, ?, ?, ?, ?, ?, ?)",
      ).bind(projectId, number, l.language, l.additions, l.deletions, l.files, LINES_RULES_VERSION),
    ),
    // 規模（終わってからわかるもの）も、実質の行数で決め直す
    env.DB.prepare(
      `UPDATE pull_requests SET effective_additions = ?, effective_deletions = ?, effective_files = ?, lines_rules_version = ?,
         files_truncated = ?, size = ? WHERE project_id = ? AND number = ?`,
    ).bind(
      effective.add,
      effective.del,
      effective.files,
      LINES_RULES_VERSION,
      files.length >= MAX_PR_FILES ? 1 : 0,
      classifySize({ additions: effective.add, deletions: effective.del, changedFiles: effective.files }),
      projectId,
      number,
    ),
  ];
  files.length = 0; // パスはここで捨てる

  // 2. コミットごとの時刻・行数・出どころ -------------------------------------------------
  const commits = await ghPaginate<CommitItem>(token, `/repos/${p.full_name}/pulls/${number}/commits?per_page=100`, (b) => b as CommitItem[], 3);
  const shas = commits.map((c) => c.sha);
  const sessionShas = new Set(
    shas.length === 0
      ? []
      : (
          await all<{ sha: string }>(
            env.DB,
            `SELECT DISTINCT c.sha FROM session_commits c JOIN sessions s ON s.id = c.session_id
              WHERE s.project_id = ? AND c.sha IN (${shas.map(() => "?").join(",")})`,
            projectId,
            ...shas,
          )
        ).map((r) => r.sha),
  );
  for (const [i, c] of commits.entries()) {
    const tool = coauthorTool(c.commit.message);
    const origin = sessionShas.has(c.sha) ? "session" : tool !== null ? "coauthor" : "human";
    let lines: { add: number; del: number; files: number } | null = null;
    if (i < MAX_COMMIT_DETAILS) {
      const detail = (await (await ghFetch(token, `/repos/${p.full_name}/commits/${c.sha}`)).json()) as { files?: FileItem[] };
      const l = langLinesOf(detail.files ?? []);
      lines = l.reduce((a, x) => ({ add: a.add + x.additions, del: a.del + x.deletions, files: a.files + x.files }), { add: 0, del: 0, files: 0 });
    }
    statements.push(
      env.DB.prepare(
        `INSERT OR REPLACE INTO pr_commits (project_id, pr_number, sha, authored_at, committed_at, author_github_id, origin, coauthor_tool, additions, deletions, files)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        projectId,
        number,
        c.sha,
        c.commit.author?.date ?? null,
        c.commit.committer?.date ?? null,
        c.author?.id ?? null,
        origin,
        tool,
        lines?.add ?? null,
        lines?.del ?? null,
        lines?.files ?? null,
      ),
    );
  }
  // CI の結果のうち、PR 番号が分からなかったもの（フォークからの PR など）を、コミットハッシュでこの PR に結び付ける
  if (shas.length > 0) {
    statements.push(
      env.DB.prepare(
        `UPDATE pr_checks SET pr_number = ? WHERE project_id = ? AND pr_number IS NULL AND head_sha IN (SELECT value FROM json_each(?))`,
      ).bind(number, projectId, JSON.stringify(shas)),
    );
  }
  await env.DB.batch(statements);
}
