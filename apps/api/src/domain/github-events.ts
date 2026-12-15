/**
 * Webhook から取り出した値を D1 に反映する。
 * タイトル・本文はここまでに特徴量へ変換済み（github/extract.ts）。
 */
import { prCommentEnabled } from "./notify.ts";
import {
  classifyDomain,
  classifySize,
  issueRefsFromText,
  plannedSizeFromLabels,
  storyPointsFromLabels,
  TAXONOMY_VERSION,
  UNCLASSIFIED,
} from "@deploycast/shared";
import { first, run } from "../db.ts";
import { ghFetch, ghPaginate, installationToken, listPullRequestFiles } from "../github/client.ts";
import { extractEvent, type GitHubEvent, type RepoRef } from "../github/extract.ts";
import { newId, randomToken, sha256Hex } from "../lib/crypto.ts";
import { addSeconds } from "../lib/time.ts";
import type { Job } from "../queue/messages.ts";
import { linkCommitJobs, maybeStartWbs, queueBackfillLinks, scheduleWbsUpdate } from "../estimate/wbs.ts";
import { coauthorTool } from "./pr-details.ts";
import { inferSessionCommits } from "./infer-commits.ts";
import { relinkByBranch, relinkByCommits } from "./linker.ts";

const FOLLOWUP_WINDOW_SECONDS = 14 * 24 * 3600;

export async function applyGitHubEvent(env: Env, event: GitHubEvent, now: string): Promise<void> {
  switch (event.type) {
    case "installation":
      return onInstallation(env, event, now);
    case "installation_repositories": {
      // 足されたリポジトリは、ユーザーが DeployCast の画面（/repos/choose）で選ぶまで記録しない
      await ensureInstallation(env.DB, event.installationId, null, null, now);
      await run(
        env.DB,
        "UPDATE projects SET removed_at = ? WHERE github_repo_id IN (SELECT value FROM json_each(?)) AND removed_at IS NULL",
        now,
        JSON.stringify(event.removedRepoIds),
      );
      return;
    }
    case "repository":
      return onRepository(env.DB, event.action, event.repo, now);
    case "issue":
      await onIssue(env.DB, event, now);
      return queueTaskLink(env, event.repo, "issue", event.number, event.action);
    case "pull_request":
      await onPullRequest(env, event, now);
      return queueTaskLink(env, event.repo, "pr", event.number, event.action);
    case "pull_request_review":
      return onReview(env.DB, event, now);
    case "pull_request_review_comment": {
      if (event.action !== "created") return;
      const projectId = await projectIdFor(env.DB, event.repo);
      if (projectId === null) return;
      await run(env.DB, "UPDATE pull_requests SET review_comments = review_comments + 1 WHERE project_id = ? AND number = ?", projectId, event.number);
      return;
    }
    case "check_run":
      return onCheckRun(env.DB, event);
    case "push":
      await onPush(env, event, now);
      return afterPush(env, event, now);
    case "milestone": {
      const projectId = await projectIdFor(env.DB, event.repo);
      if (projectId === null) return;
      if (event.action === "deleted") {
        await run(env.DB, "DELETE FROM milestones WHERE project_id = ? AND number = ?", projectId, event.number);
        return;
      }
      await run(
        env.DB,
        `INSERT INTO milestones (project_id, number, state, due_on, created_at, closed_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (project_id, number) DO UPDATE SET state = excluded.state, due_on = excluded.due_on, closed_at = excluded.closed_at`,
        projectId,
        event.number,
        event.state,
        event.dueOn,
        event.createdAt,
        event.closedAt,
      );
      return;
    }
  }
}

export async function ensureInstallation(
  db: D1Database,
  id: number,
  accountLogin: string | null,
  accountType: string | null,
  now: string,
): Promise<void> {
  await run(
    db,
    `INSERT INTO installations (id, account_login, account_type, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET
       account_login = COALESCE(?, installations.account_login), account_type = COALESCE(?, installations.account_type)`,
    id,
    accountLogin ?? "",
    accountType ?? "",
    now,
    accountLogin,
    accountType,
  );
}

async function onInstallation(env: Env, event: Extract<GitHubEvent, { type: "installation" }>, now: string): Promise<void> {
  const db = env.DB;
  switch (event.action) {
    case "created":
      // インストール先のリポジトリは、ユーザーが DeployCast の画面（/repos/choose）で選ぶまで記録しない
      await ensureInstallation(db, event.installationId, event.accountLogin, event.accountType, now);
      return;
    case "deleted":
      await run(db, "UPDATE installations SET deleted_at = ? WHERE id = ?", now, event.installationId);
      await run(db, "UPDATE projects SET removed_at = ? WHERE installation_id = ? AND removed_at IS NULL", now, event.installationId);
      return;
    case "suspend":
      await run(db, "UPDATE installations SET suspended_at = ? WHERE id = ?", now, event.installationId);
      return;
    case "unsuspend":
      await run(db, "UPDATE installations SET suspended_at = NULL WHERE id = ?", event.installationId);
      return;
  }
}

/**
 * プロジェクトを作り（外されていたら戻し）、既存の Issue・PR の取り込みを予約する。
 * 記録するリポジトリを選んだとき（/repos/choose）に呼ばれる。何度呼んでも同じ結果になるようにする。
 * 取り込みの予約は、新しく作ったときと外されていたのを戻したときだけ行う。
 */
export async function addProject(env: Env, repo: RepoRef, now: string): Promise<void> {
  const existing = await first<{ id: string; removed_at: string | null }>(
    env.DB,
    "SELECT id, removed_at FROM projects WHERE github_repo_id = ?",
    repo.githubRepoId,
  );
  const id = existing?.id ?? newId();
  if (existing === null) {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO projects (id, github_repo_id, installation_id, full_name, is_private, path_salt, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (github_repo_id) DO NOTHING`,
      ).bind(id, repo.githubRepoId, repo.installationId, repo.fullName, repo.isPrivate ? 1 : 0, randomToken(16), now),
      env.DB.prepare("INSERT OR IGNORE INTO repo_aliases (project_id, full_name, valid_from) VALUES (?, ?, ?)").bind(id, repo.fullName, now),
    ]);
  } else {
    await run(
      env.DB,
      "UPDATE projects SET removed_at = NULL, installation_id = ?, is_private = ? WHERE id = ?",
      repo.installationId,
      repo.isPrivate ? 1 : 0,
      id,
    );
  }
  if (existing === null || existing.removed_at !== null) {
    const job: Job = { type: "backfill", projectId: id };
    await env.JOBS.send(job);
  }
}

async function onRepository(db: D1Database, action: string, repo: RepoRef, now: string): Promise<void> {
  if (action !== "renamed" && action !== "transferred") return;
  const p = await first<{ id: string; full_name: string }>(
    db,
    "SELECT id, full_name FROM projects WHERE github_repo_id = ?",
    repo.githubRepoId,
  );
  if (p === null || p.full_name === repo.fullName) return;
  await db.batch([
    db.prepare("UPDATE projects SET full_name = ? WHERE id = ?").bind(repo.fullName, p.id),
    db.prepare("UPDATE repo_aliases SET valid_to = ? WHERE project_id = ? AND valid_to IS NULL").bind(now, p.id),
    db.prepare("INSERT INTO repo_aliases (project_id, full_name, valid_from) VALUES (?, ?, ?)").bind(p.id, repo.fullName, now),
    // 新しい名前の HMAC を作り直すため、アクセス確認をやり直させる
    db.prepare(
      "UPDATE users SET access_synced_at = NULL WHERE id IN (SELECT user_id FROM user_repo_access WHERE project_id = ?)",
    ).bind(p.id),
  ]);
}

export async function projectIdFor(db: D1Database, repo: RepoRef): Promise<string | null> {
  const p = await first<{ id: string }>(
    db,
    "SELECT id FROM projects WHERE github_repo_id = ? AND removed_at IS NULL",
    repo.githubRepoId,
  );
  return p?.id ?? null;
}

async function onIssue(db: D1Database, e: Extract<GitHubEvent, { type: "issue" }>, now: string): Promise<void> {
  const projectId = await projectIdFor(db, e.repo);
  if (projectId === null) return;
  if (e.action === "deleted") {
    await run(db, "UPDATE issues SET state = 'deleted', updated_at = ? WHERE project_id = ? AND number = ?", now, projectId, e.number);
    return;
  }

  const labelDomain = classifyDomain({ labels: e.labels, filePaths: [] });
  const domain = labelDomain.domain === UNCLASSIFIED ? null : labelDomain.domain;
  const priorCompleted =
    e.authorGithubId === null
      ? 0
      : ((await first<{ n: number }>(
          db,
          "SELECT COUNT(*) AS n FROM issues WHERE project_id = ? AND author_github_id = ? AND state_reason = 'completed' AND number <> ?",
          projectId,
          e.authorGithubId,
          e.number,
        ))?.n ?? 0);
  const snapshot = JSON.stringify({ ...e.features, authorPriorCompleted: priorCompleted });

  // 着手前スナップショットは最初の1回だけ書く。分類はラベルで決まったときだけ更新する（PR 由来の分類を消さない）
  // 着手前の規模とストーリーポイントは、最初のセッションが紐付くまではラベルの変更に合わせ、その後は変えない（ADR 0007）
  await run(
    db,
    `INSERT INTO issues (project_id, number, github_issue_id, state, state_reason, labels, milestone_number,
       author_github_id, task_type, domain, taxonomy_version, snapshot_features, snapshot_taken_at, opened_at, closed_at, updated_at,
       planned_size, story_points)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (project_id, number) DO UPDATE SET
       state = excluded.state, state_reason = excluded.state_reason, labels = excluded.labels,
       milestone_number = excluded.milestone_number, closed_at = excluded.closed_at, updated_at = excluded.updated_at,
       task_type = COALESCE(excluded.task_type, issues.task_type),
       domain = COALESCE(excluded.domain, issues.domain),
       taxonomy_version = CASE WHEN excluded.domain IS NOT NULL THEN excluded.taxonomy_version ELSE issues.taxonomy_version END,
       snapshot_features = COALESCE(issues.snapshot_features, excluded.snapshot_features),
       snapshot_taken_at = COALESCE(issues.snapshot_taken_at, excluded.snapshot_taken_at),
       planned_size = CASE WHEN ${STARTED} THEN issues.planned_size ELSE excluded.planned_size END,
       story_points = CASE WHEN ${STARTED} THEN issues.story_points ELSE excluded.story_points END`,
    projectId,
    e.number,
    e.githubIssueId,
    e.state,
    e.stateReason,
    JSON.stringify(e.labels),
    e.milestoneNumber,
    e.authorGithubId,
    e.taskType,
    domain,
    domain === null ? null : TAXONOMY_VERSION,
    snapshot,
    now,
    e.openedAt,
    e.closedAt,
    e.updatedAt,
    plannedSizeFromLabels(e.labels),
    storyPointsFromLabels(e.labels),
  );
}

/** その Issue に、すでにセッションが紐付いている（着手済み）か */
const STARTED =
  "EXISTS (SELECT 1 FROM session_links l WHERE l.project_id = issues.project_id AND l.issue_number = issues.number)";

/**
 * レビュー1件ごとの状態と時刻を残す（本文は保存しない）。人による「却下」（修正依頼）の回数と間隔を後から測るため。
 * review_rounds は従来どおり、修正依頼（changes_requested）の回数
 */
async function onReview(db: D1Database, e: Extract<GitHubEvent, { type: "pull_request_review" }>, now: string): Promise<void> {
  const projectId = await projectIdFor(db, e.repo);
  if (projectId === null) return;
  const statements: D1PreparedStatement[] = [];
  if (e.reviewId !== null && (e.action === "submitted" || e.action === "dismissed")) {
    statements.push(
      db
        .prepare(
          `INSERT INTO pr_reviews (project_id, pr_number, review_id, state, reviewer_github_id, submitted_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (project_id, review_id) DO UPDATE SET state = excluded.state`,
        )
        .bind(projectId, e.prNumber, e.reviewId, e.reviewState, e.reviewerGithubId, e.submittedAt ?? now),
    );
  }
  if (e.action === "submitted" && e.reviewState === "changes_requested") {
    statements.push(
      db
        .prepare("UPDATE pull_requests SET review_rounds = review_rounds + 1, updated_at = ? WHERE project_id = ? AND number = ?")
        .bind(now, projectId, e.prNumber),
    );
  }
  if (statements.length > 0) await db.batch(statements);
}

async function onPullRequest(env: Env, e: Extract<GitHubEvent, { type: "pull_request" }>, now: string): Promise<void> {
  const db = env.DB;
  const projectId = await projectIdFor(db, e.repo);
  if (projectId === null) return;

  const size =
    e.additions !== null && e.deletions !== null && e.changedFiles !== null
      ? classifySize({ additions: e.additions, deletions: e.deletions, changedFiles: e.changedFiles })
      : null;

  await run(
    db,
    `INSERT INTO pull_requests (project_id, number, github_pr_id, state, head_ref, author_github_id, closes_issues,
       mentions_issues, labels, task_type, size, opened_at, merged_at, closed_at, merge_commit_sha, additions, deletions,
       changed_files, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (project_id, number) DO UPDATE SET
       state = excluded.state, head_ref = excluded.head_ref, closes_issues = excluded.closes_issues,
       mentions_issues = excluded.mentions_issues, labels = excluded.labels,
       task_type = COALESCE(excluded.task_type, pull_requests.task_type), size = COALESCE(excluded.size, pull_requests.size),
       merged_at = excluded.merged_at, closed_at = excluded.closed_at, merge_commit_sha = excluded.merge_commit_sha,
       additions = COALESCE(excluded.additions, pull_requests.additions),
       deletions = COALESCE(excluded.deletions, pull_requests.deletions),
       changed_files = COALESCE(excluded.changed_files, pull_requests.changed_files), updated_at = excluded.updated_at`,
    projectId,
    e.number,
    e.githubPrId,
    e.merged ? "merged" : e.state,
    e.headRef,
    e.authorGithubId,
    JSON.stringify(e.closesIssues),
    JSON.stringify(e.mentionsIssues),
    JSON.stringify(e.labels),
    e.taskType,
    size,
    e.openedAt,
    e.mergedAt,
    e.closedAt,
    e.mergeCommitSha,
    e.additions,
    e.deletions,
    e.changedFiles,
    e.updatedAt,
  );

  // レビュー依頼・準備完了・下書きへの戻しの時刻（ADR 0010 §2）
  if (e.action === "review_requested" || e.action === "ready_for_review" || e.action === "converted_to_draft") {
    await run(
      db,
      "INSERT OR IGNORE INTO pr_events (project_id, pr_number, action, occurred_at) VALUES (?, ?, ?, ?)",
      projectId,
      e.number,
      e.action,
      e.updatedAt,
    );
  }
  if (e.action === "closed" && e.merged && e.mergedAt !== null) {
    await onMerged(env, projectId, e, e.mergedAt);
    // PR へのコストのコメント（オンのときだけ）。最後の作業の記録が届くのを10分待つ
    if (await prCommentEnabled(db, projectId)) {
      const job: Job = { type: "pr_comment", projectId, number: e.number };
      await env.JOBS.send(job, { delaySeconds: 600 });
    }
  }
  // 閉じたら、言語ごとの行数とコミットごとの記録を取り込む（ADR 0010）
  if (e.action === "closed") {
    const job: Job = { type: "pr_details", projectId, number: e.number };
    await env.JOBS.send(job);
  }
  if (e.headRef !== null) await relinkByBranch(db, projectId, e.headRef, now);
}

/**
 * マージされたとき：
 * - 変更ファイルのパスから分野を決める（パスはハッシュにして手戻り検出用に残し、パス自体は捨てる）
 * - 14日以内に同じファイルを触った過去の PR に、手戻り（bug 修正）を1件数える
 * - 閉じる対象の Issue に、まだ分類がなければ PR の分類を引き継ぐ
 */
async function onMerged(
  env: Env,
  projectId: string,
  e: Extract<GitHubEvent, { type: "pull_request" }>,
  mergedAt: string,
): Promise<void> {
  const db = env.DB;
  const project = await first<{ path_salt: string }>(db, "SELECT path_salt FROM projects WHERE id = ?", projectId);
  if (project === null) return;

  let paths: string[] = [];
  try {
    paths = await listPullRequestFiles(await installationToken(env, e.repo.installationId), e.repo.fullName, e.number);
  } catch {
    // 取れなくても、ラベルだけで分類する。手戻り検出はこの PR だけ諦める
  }
  const { domain, taxonomyVersion } = classifyDomain({ labels: e.labels, filePaths: paths });
  const hashes = await Promise.all(paths.map((p) => sha256Hex(`${project.path_salt}:${p}`)));
  paths = [];

  const statements: D1PreparedStatement[] = [
    db.prepare("UPDATE pull_requests SET domain = ?, taxonomy_version = ? WHERE project_id = ? AND number = ?").bind(
      domain,
      taxonomyVersion,
      projectId,
      e.number,
    ),
    db.prepare(
      "INSERT OR IGNORE INTO pr_files (project_id, pr_number, path_hash) SELECT ?, ?, j.value FROM json_each(?) j",
    ).bind(projectId, e.number, JSON.stringify(hashes)),
  ];
  if (e.taskType === "bug" && hashes.length > 0) {
    statements.push(
      db.prepare(
        `UPDATE pull_requests SET followup_fix_count = followup_fix_count + 1
          WHERE project_id = ? AND number <> ? AND merged_at IS NOT NULL AND merged_at >= ? AND merged_at < ?
            AND number IN (SELECT pr_number FROM pr_files WHERE project_id = ? AND path_hash IN (SELECT value FROM json_each(?)))`,
      ).bind(projectId, e.number, addSeconds(mergedAt, -FOLLOWUP_WINDOW_SECONDS), mergedAt, projectId, JSON.stringify(hashes)),
    );
  }
  if (e.closesIssues.length > 0) {
    statements.push(
      db.prepare(
        `UPDATE issues SET
           domain = CASE WHEN domain IS NULL OR domain = ? THEN ? ELSE domain END,
           taxonomy_version = CASE WHEN domain IS NULL OR domain = ? THEN ? ELSE taxonomy_version END,
           task_type = COALESCE(task_type, ?), size = COALESCE(size, (SELECT size FROM pull_requests WHERE project_id = ? AND number = ?))
         WHERE project_id = ? AND number IN (SELECT value FROM json_each(?))`,
      ).bind(UNCLASSIFIED, domain, UNCLASSIFIED, taxonomyVersion, e.taskType, projectId, e.number, projectId, JSON.stringify(e.closesIssues)),
    );
  }
  await db.batch(statements);
}

/**
 * コミットの作成者のログイン名から、GitHub の数字の ID を引く（ADR 0021）。ログイン名は保存しない。
 * push した人と同じなら API を呼ばない。ほかの人は KV に30日だけ覚えておく
 */
async function authorIds(env: Env, e: Extract<GitHubEvent, { type: "push" }>): Promise<Map<string, number>> {
  const ids = new Map<string, number>();
  if (e.senderLogin !== null && e.senderGithubId !== null) ids.set(e.senderLogin.toLowerCase(), e.senderGithubId);
  const rest = [...new Set(e.commits.map((c) => c.authorLogin?.toLowerCase()).filter((l): l is string => l != null && !ids.has(l)))].slice(0, 20);
  if (rest.length === 0) return ids;
  let token: string | null = null;
  for (const login of rest) {
    const key = `gh-user-id:${login}`;
    const cached = await env.CACHE.get(key);
    if (cached !== null) {
      ids.set(login, Number(cached));
      continue;
    }
    try {
      token ??= await installationToken(env, e.repo.installationId);
      const res = await ghFetch(token, `/users/${encodeURIComponent(login)}`);
      const id = ((await res.json()) as { id?: unknown }).id;
      if (typeof id === "number") {
        ids.set(login, id);
        await env.CACHE.put(key, String(id), { expirationTtl: 30 * 24 * 3600 });
      }
    } catch (err) {
      console.error("author id lookup failed", err instanceof Error ? err.message : err);
    }
  }
  return ids;
}

const utc = (t: string | null): string | null => {
  if (t === null) return null;
  const d = new Date(t);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

async function onPush(env: Env, e: Extract<GitHubEvent, { type: "push" }>, now: string): Promise<void> {
  const db = env.DB;
  const projectId = await projectIdFor(db, e.repo);
  if (projectId === null || e.commits.length === 0) return;
  const ids = await authorIds(env, e);
  const rows = e.commits.map((c) => ({
    sha: c.sha,
    closes: c.closes,
    mentions: c.mentions,
    revertsSha: c.revertsSha,
    author: c.authorLogin === null ? null : (ids.get(c.authorLogin.toLowerCase()) ?? null),
    at: utc(c.committedAt),
    tool: c.coauthorTool,
  }));
  const statements = [
    db.prepare(
      `INSERT INTO commit_refs (project_id, sha, closes_issues, mentions_issues, reverts_sha, pushed_at, author_github_id, committed_at, coauthor_tool, pusher_github_id)
       SELECT ?, j.value->>'sha', j.value->'closes', j.value->'mentions', j.value->>'revertsSha', ?, j.value->>'author', j.value->>'at', j.value->>'tool', ? FROM json_each(?) j
       WHERE true
       ON CONFLICT (project_id, sha) DO UPDATE SET
         author_github_id = COALESCE(commit_refs.author_github_id, excluded.author_github_id),
         pusher_github_id = COALESCE(commit_refs.pusher_github_id, excluded.pusher_github_id),
         committed_at = COALESCE(commit_refs.committed_at, excluded.committed_at),
         coauthor_tool = COALESCE(commit_refs.coauthor_tool, excluded.coauthor_tool)`,
    ).bind(projectId, e.pushedAt, e.senderGithubId, JSON.stringify(rows)),
  ];
  // revert されたマージコミットを持つ PR に印をつける（受け入れ結果の質。§5.4）
  for (const c of e.commits) {
    if (c.revertsSha === null) continue;
    statements.push(
      db.prepare(
        `UPDATE pull_requests SET reverted_at = COALESCE(reverted_at, ?)
          WHERE project_id = ? AND merge_commit_sha IS NOT NULL AND substr(merge_commit_sha, 1, length(?)) = ?`,
      ).bind(e.pushedAt, projectId, c.revertsSha, c.revertsSha),
    );
  }
  await db.batch(statements);
  // CLI が拾えなかったセッションのコミットを補う（ADR 0030 §3）
  await inferSessionCommits(db, projectId);
  await relinkByCommits(
    db,
    projectId,
    e.commits.map((c) => c.sha),
    now,
  );
  const branch = e.ref.startsWith("refs/heads/") ? e.ref.slice("refs/heads/".length) : null;
  if (branch !== null) await relinkByBranch(db, projectId, branch, now);
}

/** CI のチェック1回ごと（ADR 0010 §3）。チェック名はリポジトリごとのソルト付きハッシュだけを残す */
async function onCheckRun(db: D1Database, e: Extract<GitHubEvent, { type: "check_run" }>): Promise<void> {
  const project = await first<{ id: string; path_salt: string }>(
    db,
    "SELECT p.id, p.path_salt FROM projects p WHERE p.github_repo_id = ? AND p.removed_at IS NULL",
    e.repo.githubRepoId,
  );
  if (project === null) return;
  const nameHash = await sha256Hex(`${project.path_salt}:check:${e.name}`);
  await run(
    db,
    `INSERT INTO pr_checks (project_id, check_run_id, pr_number, name_hash, app_id, head_sha, status, conclusion, started_at, completed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (project_id, check_run_id) DO UPDATE SET
       pr_number = COALESCE(excluded.pr_number, pr_checks.pr_number), status = excluded.status, conclusion = excluded.conclusion,
       started_at = COALESCE(excluded.started_at, pr_checks.started_at), completed_at = excluded.completed_at`,
    project.id,
    e.checkRunId,
    e.prNumbers[0] ?? null,
    nameHash,
    e.appId,
    e.headSha,
    e.status,
    e.conclusion,
    e.startedAt,
    e.completedAt,
  );
}

/** Issue・PR が作られた・タイトルが変わったときに、機能に対応づける仕事を積む（ADR 0011 §2）。WBS がなければ何もしない */
async function queueTaskLink(env: Env, repo: RepoRef, kind: "issue" | "pr", number: number, action: string): Promise<void> {
  if (action !== "opened" && action !== "edited" && action !== "reopened") return;
  const projectId = await projectIdFor(env.DB, repo);
  if (projectId === null) return;
  const hasFeatures = await first<{ id: string }>(env.DB, "SELECT id FROM wbs_features WHERE project_id = ? AND removed_at IS NULL LIMIT 1", projectId);
  if (hasFeatures === null) return;
  const job: Job = { type: "link_task", projectId, kind, number };
  await env.JOBS.send(job);
}

/**
 * 機能一覧（WBS）があるプロジェクトへの push：コミットを機能に対応づけ（ADR 0012 §2）、
 * 既定のブランチなら1時間後に要件定義書の差分を見る仕事を積む（ADR 0011 §1）。
 * まだ要件定義書が見つかっていないプロジェクトなら、既定のブランチへの push で探し直す
 */
async function afterPush(env: Env, e: Extract<GitHubEvent, { type: "push" }>, now: string): Promise<void> {
  const projectId = await projectIdFor(env.DB, e.repo);
  if (projectId === null) return;
  const toDefault = e.defaultBranch !== null && e.ref === `refs/heads/${e.defaultBranch}` && e.after !== null && !/^0+$/.test(e.after);
  if (toDefault && (await maybeStartWbs(env, projectId, now, "push"))) return;
  const hasFeatures = await first<{ id: string }>(env.DB, "SELECT id FROM wbs_features WHERE project_id = ? AND removed_at IS NULL LIMIT 1", projectId);
  if (hasFeatures === null) return;
  // 1つの仕事で対応づけるのは 50件までなので、push のコミットを全部、50件ずつの仕事に分ける
  const jobs = linkCommitJobs(projectId, e.commits.map((c) => c.sha));
  if (jobs.length > 0) await env.JOBS.sendBatch(jobs.map((body) => ({ body })));
  if (toDefault && e.after !== null) {
    await scheduleWbsUpdate(env, projectId, e.after, now);
  }
}

/** App を入れたときに取り込む、既定のブランチの過去のコミットの数（ADR 0027） */
export const BACKFILL_COMMITS = 1000;

/**
 * 入れる前のコミットを取り込む（ADR 0027）。既定のブランチの新しいものから BACKFILL_COMMITS 件。
 * メッセージは保存せず、Issue の番号・作成者の GitHub の ID・時刻・AI ツールの Co-Authored-By だけを残す。push の時刻はコミットの時刻で代える
 */
export async function backfillCommits(db: D1Database, token: string, projectId: string, fullName: string, now: string): Promise<number> {
  let list: Record<string, unknown>[];
  try {
    list = await ghPaginate(token, `/repos/${fullName}/commits?per_page=100`, (b) => b as Record<string, unknown>[], Math.ceil(BACKFILL_COMMITS / 100));
  } catch (err) {
    // 空のリポジトリ（409）などは取り込むものがない
    console.error("commit backfill failed", err instanceof Error ? err.message : err);
    return 0;
  }
  const rows = list.slice(0, BACKFILL_COMMITS).flatMap((c) => {
    const sha = typeof c["sha"] === "string" ? c["sha"] : null;
    const commit = (c["commit"] ?? {}) as { message?: unknown; committer?: { date?: unknown }; author?: { date?: unknown } };
    if (sha === null) return [];
    const message = typeof commit.message === "string" ? commit.message : "";
    const refs = issueRefsFromText(message);
    const date = typeof commit.committer?.date === "string" ? commit.committer.date : typeof commit.author?.date === "string" ? commit.author.date : null;
    const author = (c["author"] ?? null) as { id?: unknown } | null;
    return [
      {
        sha,
        closes: refs.closes,
        mentions: refs.mentions,
        revertsSha: /This reverts commit ([0-9a-f]{7,40})/.exec(message)?.[1] ?? null,
        author: typeof author?.id === "number" ? author.id : null,
        at: utc(date) ?? now,
        tool: coauthorTool(message),
      },
    ];
  });
  if (rows.length === 0) return 0;
  await run(
    db,
    `INSERT INTO commit_refs (project_id, sha, closes_issues, mentions_issues, reverts_sha, pushed_at, author_github_id, committed_at, coauthor_tool, backfilled)
     SELECT ?, j.value->>'sha', j.value->'closes', j.value->'mentions', j.value->>'revertsSha', j.value->>'at', j.value->>'author', j.value->>'at', j.value->>'tool', 1
       FROM json_each(?) j
      WHERE true
     ON CONFLICT (project_id, sha) DO NOTHING`,
    projectId,
    JSON.stringify(rows),
  );
  return rows.length;
}

/** 既存の Issue・PR と、入れる前のコミットの取り込み（App を入れた直後）。Webhook と同じ形に変換して反映する */
export async function backfillProject(env: Env, projectId: string, now: string): Promise<void> {
  const p = await first<{ full_name: string; github_repo_id: number; installation_id: number; is_private: number }>(
    env.DB,
    "SELECT full_name, github_repo_id, installation_id, is_private FROM projects WHERE id = ? AND removed_at IS NULL",
    projectId,
  );
  if (p === null) return;
  const token = await installationToken(env, p.installation_id);
  const repository = { id: p.github_repo_id, full_name: p.full_name, private: p.is_private === 1 };
  const installation = { id: p.installation_id };

  const issues = await ghPaginate(
    token,
    `/repos/${p.full_name}/issues?state=all&per_page=100&sort=updated&direction=desc`,
    (b) => b as Record<string, unknown>[],
    5,
  );
  for (const issue of issues) {
    if ("pull_request" in issue) continue; // Issues API は PR も返す
    const e = extractEvent("issues", { action: "backfill", issue, repository, installation });
    if (e?.type === "issue") await onIssue(env.DB, e, now);
  }

  const pulls = await ghPaginate(
    token,
    `/repos/${p.full_name}/pulls?state=all&per_page=100&sort=updated&direction=desc`,
    (b) => b as Record<string, unknown>[],
    5,
  );
  for (const pull_request of pulls) {
    const e = extractEvent("pull_request", { action: "backfill", pull_request, repository, installation });
    if (e?.type === "pull_request") await onPullRequest(env, e, now);
  }

  await backfillCommits(env.DB, token, projectId, p.full_name, now);
  // 機能の一覧がもうあれば（選び直したリポジトリなど）、すぐ機能に対応づける。なければ一覧ができたときに対応づける（wbs.ts）
  const hasFeatures = await first<{ id: string }>(env.DB, "SELECT id FROM wbs_features WHERE project_id = ? AND removed_at IS NULL LIMIT 1", projectId);
  if (hasFeatures !== null) await queueBackfillLinks(env, projectId);
}
