/**
 * ダッシュボードのデータを D1 から読み、aggregate で数字にする（ADR 0012）。
 * タスクは WBS の機能。機能の名前は暗号化して保存しているので、ここで復号する（ADR 0011 §4）。
 */
import { all, first } from "../db.ts";
import { decrypt } from "../lib/crypto.ts";
import { ghPaginate, installationToken } from "../github/client.ts";
import { fpOf } from "../estimate/gamma.ts";
import { type AggregateInput, aggregate } from "./aggregate.ts";
import { zeroSkippedTurns } from "./attribution.ts";
import { latestBaseline } from "./evm.ts";
import { jstDay, learnPace, type WorkDay } from "./pace.ts";
import { dailySupervision, promptRates } from "../estimate/prompt-model.ts";
import type { DashboardData } from "./dashboard-types.ts";

export interface ProjectRow {
  id: string;
  full_name: string;
  installation_id: number;
}

/** ユーザーが見てよいプロジェクトか（GitHub 上でアクセスできるか） */
export async function accessibleProject(db: D1Database, userId: string, projectId: string): Promise<ProjectRow | null> {
  return first<ProjectRow>(
    db,
    `SELECT p.id, p.full_name, p.installation_id FROM projects p
      WHERE p.id = ? AND p.removed_at IS NULL
        AND EXISTS (SELECT 1 FROM user_repo_access a WHERE a.user_id = ? AND a.project_id = p.id)`,
    projectId,
    userId,
  );
}

export async function userProjectRows(db: D1Database, userId: string): Promise<ProjectRow[]> {
  return all<ProjectRow>(
    db,
    `SELECT DISTINCT p.id, p.full_name, p.installation_id FROM user_repo_access a JOIN projects p ON p.id = a.project_id
      WHERE a.user_id = ? AND p.removed_at IS NULL ORDER BY p.full_name`,
    userId,
  );
}

/**
 * @param encryptionKey 機能の名前を復号する鍵。省くと名前を「機能 N」にする（予測の記録など、名前が要らないとき）
 */
export async function computeDashboard(db: D1Database, project: ProjectRow, now: string, encryptionKey?: string): Promise<DashboardData> {
  return aggregate(await loadAggregateInput(db, project, now, encryptionKey));
}

/** 集計の入力を D1 から読む（画面の数字と、研究用の機能ごとの実績で同じものを使う） */
export async function loadAggregateInput(db: D1Database, project: ProjectRow, now: string, encryptionKey?: string): Promise<AggregateInput> {
  const version = await first<{ id: string; status: string }>(
    db,
    // 探している途中（queued）は、前の結果で見せる（見つからなかったあとに探し直している間も「見つからない」のまま）
    "SELECT id, status FROM wbs_versions WHERE project_id = ? AND status != 'queued' ORDER BY created_at DESC LIMIT 1",
    project.id,
  );
  const [features, sessions, usage, sessionCommits, commitLinks, branchLinks, taskLinks, issues, milestones, agentDone, marks, pushes, days, rates, deadline, baseline, okVersion, supervision, turnTimes] = await Promise.all([
    all<
      FpColumns & { id: string; ordinal: number; name_enc: string; description_enc: string | null; bottomup_tokens_in: number | null; bottomup_tokens_out: number | null; bottomup_minutes: number | null; user_state: string | null; user_state_at: string | null }
    >(
      db,
      `SELECT id, ordinal, name_enc, description_enc, bottomup_tokens_in, bottomup_tokens_out, bottomup_minutes, user_state, user_state_at,
              fp_ei, fp_eo, fp_eq, fp_ilf, fp_eif, fp_complexity
         FROM wbs_features WHERE project_id = ? AND removed_at IS NULL ORDER BY ordinal`,
      project.id,
    ),
    all<{ id: string; started_at: string; cost_microusd_equiv: number | null; usage_status: string; active_seconds: number; failure_count: number; branch: string | null; issue_number: number | null; pr_number: number | null }>(
      db,
      `SELECT s.id, s.started_at, s.cost_microusd_equiv, s.usage_status, s.active_seconds, s.failure_count, s.branch, l.issue_number, l.pr_number
         FROM sessions s LEFT JOIN session_links l ON l.session_id = s.id WHERE s.project_id = ?`,
      project.id,
    ),
    all<{ session_id: string; model_id: string; tokens_out: number; cost_microusd: number | null }>(
      db,
      `SELECT u.session_id, u.model_id, u.tokens_out, u.cost_microusd FROM session_usage u
         JOIN sessions s ON s.id = u.session_id WHERE s.project_id = ?`,
      project.id,
    ),
    all<{ session_id: string; sha: string }>(
      db,
      "SELECT c.session_id, c.sha FROM session_commits c JOIN sessions s ON s.id = c.session_id WHERE s.project_id = ?",
      project.id,
    ),
    // コミットの機能と、ファイルごとの判定による機能ごとの行数（ADR 0030 §2）
    all<{ sha: string; feature_id: string | null; finishing: number | null; committed_at: string | null; confidence: number | null; lines: string | null }>(
      db,
      `SELECT l.sha, l.feature_id, l.finishing, l.committed_at, l.confidence,
          (SELECT json_group_array(json_object('f', x.feature_id, 'n', x.lines)) FROM commit_feature_lines x WHERE x.project_id = l.project_id AND x.sha = l.sha) AS lines
         FROM commit_feature_links l WHERE l.project_id = ?`,
      project.id,
    ),
    all<{ branch: string; feature_id: string | null }>(db, "SELECT branch, feature_id FROM branch_feature_links WHERE project_id = ?", project.id),
    all<{ kind: string; number: number; feature_id: string | null }>(
      db,
      `SELECT kind, number, feature_id FROM task_feature_links t
        WHERE project_id = ? AND linked_at = (SELECT MAX(linked_at) FROM task_feature_links x WHERE x.project_id = t.project_id AND x.kind = t.kind AND x.number = t.number)`,
      project.id,
    ),
    all<{ number: number; state: string; state_reason: string | null; closed_at: string | null }>(
      db,
      "SELECT number, state, state_reason, closed_at FROM issues WHERE project_id = ?",
      project.id,
    ),
    all<{ number: number; state: string; due_on: string | null }>(db, "SELECT number, state, due_on FROM milestones WHERE project_id = ?", project.id),
    all<{ feature_id: string; at: string }>(
      db,
      "SELECT feature_id, MAX(reported_at) AS at FROM agent_reports WHERE project_id = ? AND kind = 'complete' GROUP BY feature_id",
      project.id,
    ),
    // エージェントの機能の申告（ADR 0019）
    all<{ session_id: string; turn_index: number; feature_id: string | null; kind: string; at: string }>(
      db,
      `SELECT m.session_id, m.turn_index, m.feature_id, m.kind, m.at FROM session_feature_marks m
         JOIN sessions s ON s.id = m.session_id WHERE s.project_id = ?`,
      project.id,
    ),
    // push されたコミット（エージェントの完了の申告を確定する。ADR 0019 §5）。セッションのコミットと、機能に対応づいたコミットだけ
    all<{ sha: string; pushed_at: string }>(
      db,
      `SELECT r.sha, r.pushed_at FROM commit_refs r
        WHERE r.project_id = ?
          AND (r.sha IN (SELECT c.sha FROM session_commits c JOIN sessions s ON s.id = c.session_id WHERE s.project_id = ?)
               OR r.sha IN (SELECT sha FROM commit_feature_links WHERE project_id = ?))`,
      project.id,
      project.id,
      project.id,
    ),
    workDays(db, project.id),
    promptRates(db, project.id),
    projectDeadline(db, project.id),
    latestBaseline(db, project.id),
    first<{ id: string }>(db, "SELECT id FROM wbs_versions WHERE project_id = ? AND status = 'ok' ORDER BY created_at DESC LIMIT 1", project.id),
    dailySupervision(db, project.id),
    // プロンプトごとの時刻とトークン。作業を機能に割り当て（ADR 0030）、AC（使った金額）をプロンプトがあった日に配る（ADR 0024）
    all<{ session_id: string; turn_index: number; started_at: string; ended_at: string | null; tokens: number | null }>(
      db,
      `SELECT t.session_id, t.turn_index, t.started_at, t.ended_at,
          CASE WHEN t.tokens_in IS NULL OR t.tokens_out IS NULL THEN NULL
               ELSE t.tokens_in + t.tokens_out + COALESCE(t.tokens_cache_read, 0) + COALESCE(t.tokens_cache_write, 0) END AS tokens
         FROM session_turns t JOIN sessions s ON s.id = t.session_id WHERE s.project_id = ?`,
      project.id,
    ),
  ]);
  const agentDoneAt = new Map(agentDone.map((a) => [a.feature_id, a.at]));

  const names = await Promise.all(
    features.map(async (f) => {
      if (encryptionKey === undefined) return `機能 ${f.ordinal}`;
      try {
        return await decrypt(encryptionKey, f.name_enc);
      } catch {
        return `機能 ${f.ordinal}`;
      }
    }),
  );
  // 機能の説明（タスクの一覧で名前の下に出す）。読めなければ出さない
  const descriptions = await Promise.all(
    features.map(async (f) => {
      if (encryptionKey === undefined || f.description_enc === null) return null;
      try {
        return await decrypt(encryptionKey, f.description_enc);
      } catch {
        return null;
      }
    }),
  );
  const turns = zeroSkippedTurns(turnTimes.map((t) => ({ sessionId: t.session_id, turnIndex: t.turn_index, startedAt: t.started_at, endedAt: t.ended_at, tokens: t.tokens })));
  const plan: "none" | "pending" | "ready" =
    features.length > 0 ? "ready" : version === null || version.status === "failed" ? "pending" : version.status === "skipped" ? "none" : "pending";

  return {
    project: { id: project.id, fullName: project.full_name },
    now,
    plan,
    features: features.map((f, i) => ({
      id: f.id,
      ordinal: f.ordinal,
      name: names[i] ?? `機能 ${f.ordinal}`,
      description: descriptions[i] ?? null,
      estTokensIn: f.bottomup_tokens_in,
      estTokensOut: f.bottomup_tokens_out,
      userState: f.user_state === "done" || f.user_state === "doing" ? f.user_state : null,
      userStateAt: f.user_state_at,
      agentDoneAt: agentDoneAt.get(f.id) ?? null,
      fp: fpOf({ ...f, project_id: project.id, domain: null, story_points: null }) || null,
      bottomupMinutes: f.bottomup_minutes,
    })),
    sessions: sessions.map((s) => ({
      id: s.id,
      startedAt: s.started_at,
      costMicro: s.cost_microusd_equiv,
      usageUnread: s.usage_status === "parse_failed",
      activeSeconds: s.active_seconds,
      failed: s.failure_count > 0,
      branch: s.branch,
      issueNumber: s.issue_number,
      prNumber: s.pr_number,
    })),
    usage: usage.map((u) => ({ sessionId: u.session_id, modelId: u.model_id, outputTokens: u.tokens_out, costMicro: u.cost_microusd })),
    sessionCommits: sessionCommits.map((c) => ({ sessionId: c.session_id, sha: c.sha })),
    commitLinks: commitLinks.map((c) => ({
      sha: c.sha,
      featureId: c.feature_id,
      finishing: c.finishing,
      committedAt: c.committed_at,
      confidence: c.confidence,
      lines: (JSON.parse(c.lines ?? "[]") as { f: string | null; n: number }[]).map((l) => ({ featureId: l.f, lines: l.n })),
    })),
    branchLinks: branchLinks.map((b) => ({ branch: b.branch, featureId: b.feature_id })),
    taskLinks: taskLinks.flatMap((t) => (t.kind === "issue" || t.kind === "pr" ? [{ kind: t.kind, number: t.number, featureId: t.feature_id }] : [])),
    issues: issues.map((i) => ({ number: i.number, state: i.state, stateReason: i.state_reason, closedAt: i.closed_at })),
    milestones: milestones.map((m) => ({ number: m.number, state: m.state, dueOn: m.due_on })),
    marks: marks.flatMap((m) =>
      m.kind === "declare" || m.kind === "complete" ? [{ sessionId: m.session_id, turnIndex: m.turn_index, featureId: m.feature_id, kind: m.kind, at: m.at }] : [],
    ),
    turns,
    turnTimes: turns.map((t) => ({ sessionId: t.sessionId, at: t.startedAt, tokens: t.tokens })),
    pushes: pushes.map((p) => ({ sha: p.sha, pushedAt: p.pushed_at })),
    pace: { days, deadline, accountDays: await contributorDays(db, project.id, days, now) },
    promptRates: rates,
    supervision,
    baseline,
    wbsVersionId: okVersion?.id ?? null,
  };
}

type FpColumns = { fp_ei: number | null; fp_eo: number | null; fp_eq: number | null; fp_ilf: number | null; fp_eif: number | null; fp_complexity: string | null };

/**
 * 作業日（ADR 0023）：プロンプトかコミットが1件以上ある日（日本時間）と、その日に始まったセッションの作業時間。
 * コミットの時刻がない古い記録は push の時刻で代える
 */
export async function workDays(db: D1Database, projectId: string): Promise<WorkDay[]> {
  const rows = await all<{ d: string; secs: number }>(
    db,
    `SELECT d, SUM(secs) AS secs FROM (
        SELECT date(s.started_at, '+9 hours') AS d, s.active_seconds AS secs FROM sessions s
         WHERE s.project_id = ? AND EXISTS (SELECT 1 FROM session_turns t WHERE t.session_id = s.id)
        UNION ALL
        SELECT date(t.started_at, '+9 hours'), 0 FROM session_turns t JOIN sessions s ON s.id = t.session_id WHERE s.project_id = ?
        UNION ALL
        SELECT date(COALESCE(r.committed_at, r.pushed_at), '+9 hours'), 0 FROM commit_refs r WHERE r.project_id = ?
      ) WHERE d IS NOT NULL GROUP BY d`,
    projectId,
    projectId,
    projectId,
  );
  return rows.map((r) => ({ date: r.d, activeSeconds: r.secs }));
}

/** アカウントのペースを合わせる人数の上限（最近作業した順） */
const MAX_PACE_ACCOUNTS = 10;

/**
 * アカウントの作業日（ADR 0027）：その人のすべてのリポジトリ（登録していないものも含む）のセッションとプロンプトから。
 * コミットはアカウントに結びつかないので入れない
 */
export async function accountWorkDays(db: D1Database, userId: string): Promise<WorkDay[]> {
  const rows = await all<{ d: string; secs: number }>(
    db,
    `SELECT d, SUM(secs) AS secs FROM (
        SELECT date(s.started_at, '+9 hours') AS d, s.active_seconds AS secs FROM sessions s
         WHERE s.user_id = ? AND EXISTS (SELECT 1 FROM session_turns t WHERE t.session_id = s.id)
        UNION ALL
        SELECT date(t.started_at, '+9 hours'), 0 FROM session_turns t JOIN sessions s ON s.id = t.session_id WHERE s.user_id = ?
      ) WHERE d IS NOT NULL GROUP BY d`,
    userId,
    userId,
  );
  return rows.map((r) => ({ date: r.d, activeSeconds: r.secs }));
}

/**
 * このリポジトリで作業したことのある人の、アカウントの作業日（ADR 0027）。
 * リポジトリの記録だけでペースを学べるときは使わないので、問い合わせない
 */
async function contributorDays(db: D1Database, projectId: string, projectDays: WorkDay[], now: string): Promise<WorkDay[][]> {
  if (learnPace(projectDays, jstDay(now)).learned) return [];
  const users = await all<{ user_id: string }>(
    db,
    "SELECT user_id FROM sessions WHERE project_id = ? GROUP BY user_id ORDER BY MAX(started_at) DESC LIMIT ?",
    projectId,
    MAX_PACE_ACCOUNTS,
  );
  return Promise.all(users.map((u) => accountWorkDays(db, u.user_id)));
}

/** 入力された納期（最新の行。消したときは null） */
export async function projectDeadline(db: D1Database, projectId: string): Promise<string | null> {
  const r = await first<{ due_on: string | null }>(db, "SELECT due_on FROM project_deadlines WHERE project_id = ? ORDER BY id DESC LIMIT 1", projectId);
  return r?.due_on ?? null;
}

/**
 * マイルストーンのタイトルを GitHub から取得して付ける（保存はしない）。機能の名前は復号済み。
 * 失敗しても画面は出す（番号だけになる）。
 */
export async function withTitles(env: Env, project: ProjectRow, d: DashboardData): Promise<DashboardData> {
  if (d.milestones.length === 0) return d;
  try {
    const token = await installationToken(env, project.installation_id);
    const milestones = await ghPaginate(token, `/repos/${project.full_name}/milestones?state=all&per_page=100`, (b) => b as { number: number; title: string }[], 1);
    const mTitles = new Map(milestones.map((m) => [m.number, m.title]));
    return { ...d, milestones: d.milestones.map((m) => ({ ...m, title: mTitles.get(m.number) ?? null })) };
  } catch (err) {
    console.error("title fetch failed", err instanceof Error ? err.message : err);
    return d;
  }
}
