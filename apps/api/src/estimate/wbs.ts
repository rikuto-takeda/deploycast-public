/**
 * 要件定義書から WBS（機能の一覧）と見積もりを作る（ADR 0011 §1、ADR 0012）。
 *
 * - 作り始めるのは、そのリポジトリに Claude Code のセッションが初めて届いたとき。リポジトリを追加しただけでは読まない
 * - 要件定義書が見つからなかったときは、既定のブランチへの push のたびと、セッションが届いたとき（10分に1回まで）に探し直す。
 *   探すのは GitHub の API だけで、AI を呼ぶのは見つかったときだけ
 * - 読ませる文書は AI を使わずにコードで選ぶ（discover.ts）。見つからなければ AI は呼ばない
 * - 要件定義書は1回だけ読ませ、WBS・FP・SP・ボトムアップをまとめて出させる
 * - 書き換えられたときは、最後のコミットから1時間待って、差分だけを読ませる（doc-diff.ts）
 */
import { all, first, run } from "../db.ts";
import { ghFetch, installationToken } from "../github/client.ts";
import { encrypt, decrypt, newId, sha256Hex } from "../lib/crypto.ts";
import { JEV_SPLIT_VERSION } from "../llm/jev.ts";
import { LlmError, runStep, type SourceDoc } from "../llm/openai.ts";
import { withinAiBudget } from "../llm/budget.ts";
import { recordLlmUsage } from "../llm/usage.ts";
import type { Job } from "../queue/messages.ts";
import { costOf, inputTokenTotals, pickInputMix, projectMainModel } from "./gamma.ts";
import { queueFpMeasure } from "./fp-measure.ts";
import { DISCOVER_RULES_VERSION, isRequirementsDoc, pathCandidates, scorePath, selectDocs, selectionFingerprint, type TreeEntry } from "./discover.ts";
import { docChanges, lineDiff, renderChanges, type CompareFile, type DocChange } from "./doc-diff.ts";
import {
  BUILD_PROMPT,
  INSTRUCTIONS,
  type EstimatedFeature,
  MAX_FEATURES,
  PROMPT_VERSION,
  UPDATE_JSON_SCHEMA,
  updatePrompt,
  WBS_JSON_SCHEMA,
  wbsOutputSchema,
  unadjustedFp,
  wbsUpdateSchema,
} from "./prompt.ts";

/** 差分を読み込むまでの待ち時間（最後のコミットから） */
export const UPDATE_DEBOUNCE_SECONDS = 3600;
/** 失敗したあと、次のセッションでもう一度作るまでの間隔 */
const RETRY_AFTER_MS = 24 * 3600_000;
/** 要件定義書が見つからなかったあと、セッションでもう一度探すまでの間隔 */
export const SEARCH_AGAIN_MS = 10 * 60_000;
/** 差分の読み込みで、新しく追加された文書の中身を取って調べる数の上限（GitHub の API の呼び出しを抑える） */
const MAX_NEW_DOC_READS = 20;

/**
 * 差分の確認の結果（文書のパスは残さず、数だけ）。何もしなかったときも理由を残し、止まったまま気づかないことを防ぐ。
 * あとの push に任せたとき（superseded）は、すぐ次の確認があるので残さない
 */
export type WbsCheckOutcome = "disabled" | "over_budget" | "no_wbs" | "same_commit" | "no_repo" | "no_doc_changes" | "updated" | "failed";

async function recordCheck(
  env: Env,
  projectId: string,
  now: string,
  outcome: WbsCheckOutcome,
  detail: { headSha?: string; filesChanged?: number; docChanges?: number; newDocCandidates?: number; newDocs?: number; versionId?: string } = {},
): Promise<void> {
  await run(
    env.DB,
    `INSERT INTO wbs_update_checks (project_id, checked_at, head_sha, outcome, files_changed, doc_changes, new_doc_candidates, new_docs, wbs_version_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    projectId,
    now,
    detail.headSha ?? null,
    outcome,
    detail.filesChanged ?? null,
    detail.docChanges ?? null,
    detail.newDocCandidates ?? null,
    detail.newDocs ?? null,
    detail.versionId ?? null,
  );
}

/** 見積もりの AI を使うか（ADR 0011 §6）。止めたときや鍵がないときは、エラーにせず飛ばす */
export function estimatesEnabled(env: Env): boolean {
  // .dev.vars や secret に書いていないと undefined になる。空と同じに扱う
  return env.ESTIMATES !== "off" && (env.OPENAI_API_KEY ?? "") !== "";
}

/**
 * セッションが届いたとき（trigger = session）と、既定のブランチへの push のとき（trigger = push）に呼ぶ。
 * まだ WBS がなければ作る仕事を積む（同じプロジェクトで二重に積まない）。
 * - 最初の1回はセッションのときだけ（リポジトリを追加しただけでは読まない）
 * - 前回失敗していて、24時間以上たっていれば作り直す
 * - 前回は要件定義書が見つからなかった：push ならすぐ、セッションなら前に探してから10分たっていれば探し直す
 */
export async function maybeStartWbs(env: Env, projectId: string, now: string, trigger: "session" | "push" = "session"): Promise<boolean> {
  const latest = await first<{ status: string; created_at: string }>(
    env.DB,
    `SELECT status, COALESCE(searched_at, created_at) AS created_at FROM wbs_versions WHERE project_id = ? AND kind = 'initial'
       AND NOT EXISTS (SELECT 1 FROM wbs_versions o WHERE o.project_id = wbs_versions.project_id AND o.status = 'ok')
     ORDER BY created_at DESC LIMIT 1`,
    projectId,
  );
  const hasOk = await first<{ id: string }>(env.DB, "SELECT id FROM wbs_versions WHERE project_id = ? AND status = 'ok' LIMIT 1", projectId);
  if (hasOk !== null) return false;
  const since = latest === null ? 0 : Date.parse(now) - Date.parse(latest.created_at);
  const again =
    latest === null
      ? trigger === "session"
      : latest.status === "failed"
        ? since >= RETRY_AFTER_MS
        : latest.status === "skipped" && (trigger === "push" || since >= SEARCH_AGAIN_MS);
  if (!again) return false;
  const id = newId();
  await run(
    env.DB,
    `INSERT INTO wbs_versions (id, project_id, created_at, docs_count, docs_bytes, open_issues_count, model_id, prompt_version, status, kind)
     VALUES (?, ?, ?, 0, 0, 0, '', ?, 'queued', 'initial')`,
    id,
    projectId,
    now,
    PROMPT_VERSION,
  );
  const job: Job = { type: "wbs_build", projectId, versionId: id };
  await env.JOBS.send(job);
  return true;
}

export interface RepoContext {
  token: string;
  fullName: string;
  salt: string;
}

export async function repoContext(env: Env, projectId: string): Promise<RepoContext | null> {
  const p = await first<{ full_name: string; installation_id: number; path_salt: string }>(
    env.DB,
    "SELECT full_name, installation_id, path_salt FROM projects WHERE id = ? AND removed_at IS NULL",
    projectId,
  );
  if (p === null) return null;
  return { token: await installationToken(env, p.installation_id), fullName: p.full_name, salt: p.path_salt };
}

interface HeadInfo {
  sha: string;
  /** そのコミットの日時（要件定義書のその版の日時） */
  committedAt: string | null;
  repo: { defaultBranch: string; createdAt: string | null; language: string | null };
}

export async function headInfo(ctx: RepoContext): Promise<HeadInfo> {
  const repo = (await (await ghFetch(ctx.token, `/repos/${ctx.fullName}`)).json()) as { default_branch: string; created_at?: string; language?: string | null };
  const commit = (await (await ghFetch(ctx.token, `/repos/${ctx.fullName}/commits/${encodeURIComponent(repo.default_branch)}`)).json()) as {
    sha: string;
    commit?: { committer?: { date?: string } };
  };
  return {
    sha: commit.sha,
    committedAt: commit.commit?.committer?.date ?? null,
    repo: { defaultBranch: repo.default_branch, createdAt: repo.created_at ?? null, language: repo.language ?? null },
  };
}

/** リポジトリの情報（研究用。既定のブランチ・作った日・主な言語）を残す */
async function saveRepoInfo(env: Env, projectId: string, info: HeadInfo["repo"], now: string): Promise<void> {
  await run(
    env.DB,
    "UPDATE projects SET default_branch = ?, repo_created_at = ?, primary_language = ?, repo_info_at = ? WHERE id = ?",
    info.defaultBranch,
    info.createdAt,
    info.language,
    now,
    projectId,
  );
}

async function readFile(ctx: RepoContext, path: string, ref: string): Promise<string> {
  const encoded = path.split("/").map(encodeURIComponent).join("/");
  const res = await ghFetch(ctx.token, `/repos/${ctx.fullName}/contents/${encoded}?ref=${ref}`, { headers: { accept: "application/vnd.github.raw+json" } });
  return res.text();
}

const hashPath = (ctx: RepoContext, path: string) => sha256Hex(`${ctx.salt}:${path}`);

/** AI の応答を読む。形が壊れていたら、30分以内にもう一度だけ頼む（文書はキャッシュから読まれる） */
export async function askJson<T>(
  env: Env,
  projectId: string,
  base: Parameters<typeof runStep>[1],
  parse: (v: unknown) => T,
  now: string,
  /** 利用料の記録の区分（最初の読み込み／差分の読み込み）と、どの版の読み込みか */
  usage: { purpose: "wbs" | "wbs_update" | "fp_measure"; versionId: string | null },
): Promise<{ value: T; modelId: string }> {
  let prompt = base.prompt;
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await runStep(env.OPENAI_API_KEY, { ...base, prompt });
    await recordLlmUsage(env.DB, {
      projectId,
      purpose: usage.purpose,
      ...(usage.versionId === null ? {} : { wbsVersionId: usage.versionId }),
      modelId: r.modelId,
      inputTokens: r.usage.inputTokens,
      outputTokens: r.usage.outputTokens,
      cacheReadTokens: r.usage.cachedTokens,
      cacheWriteTokens: r.usage.cacheWriteTokens,
      costMicro: r.costMicro,
      createdAt: now,
    });
    try {
      return { value: parse(JSON.parse(r.text)), modelId: r.modelId };
    } catch {
      prompt = `${base.prompt}\n\n前の応答は、指定した JSON の形になっていませんでした。形を守って、もう一度出してください。`;
    }
  }
  throw new Error("invalid_output");
}

/**
 * AI が出した規模（調整前 FP の内訳・調整前 FP・SP）を履歴に残す（ADR 0010 §7）。
 * wbs_features は今の値だけを持つので、差分で変わっても最初の値がわかるようにする
 */
function sizeHistory(env: Env, featureId: string, versionId: string, now: string, f: Pick<EstimatedFeature, "fp" | "story_points">): D1PreparedStatement {
  return env.DB.prepare(
    `INSERT OR REPLACE INTO wbs_feature_sizes (feature_id, wbs_version_id, recorded_at, source, fp_ei, fp_eo, fp_eq, fp_ilf, fp_eif, fp_complexity, fp, story_points)
     VALUES (?, ?, ?, 'estimated', ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(featureId, versionId, now, f.fp.ei, f.fp.eo, f.fp.eq, f.fp.ilf, f.fp.eif, f.fp.complexity, unadjustedFp(f.fp), f.story_points);
}

async function insertFeatures(env: Env, projectId: string, versionId: string, features: EstimatedFeature[], startOrdinal: number, now: string): Promise<string[]> {
  const statements: D1PreparedStatement[] = [];
  const ids: string[] = [];
  let ordinal = startOrdinal;
  // ボトムアップの見積もりは γ が要らないので、作った時点で研究用の見積もりとしても残す（着手前）
  const model = await projectMainModel(env.DB, projectId);
  const mix = pickInputMix(await inputTokenTotals(env.DB), projectId, model);
  for (const f of features.slice(0, MAX_FEATURES)) {
    const id = newId();
    ids.push(id);
    statements.push(
      env.DB.prepare(
        `INSERT INTO feature_estimates (feature_id, method, gamma_version_id, est_tokens_in, est_tokens_out, est_cost_micro, pricing_model_id, before_start, estimated_at, est_minutes)
         VALUES (?, 'bottomup', NULL, ?, ?, ?, ?, 1, ?, ?)`,
      ).bind(id, f.bottomup.tokens_in, f.bottomup.tokens_out, costOf(f.bottomup.tokens_in, f.bottomup.tokens_out, model, now, mix), model, now, f.bottomup.minutes),
    );
    statements.unshift(
      env.DB.prepare(
        `INSERT INTO wbs_features (id, wbs_version_id, project_id, ordinal, name_enc, description_enc, domain,
           fp_ei, fp_eo, fp_eq, fp_ilf, fp_eif, fp_complexity, story_points, bottomup_minutes, bottomup_tokens_in, bottomup_tokens_out)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        id,
        versionId,
        projectId,
        ordinal++,
        await encrypt(env.ENCRYPTION_KEY, f.name),
        await encrypt(env.ENCRYPTION_KEY, f.description),
        f.domain,
        f.fp.ei,
        f.fp.eo,
        f.fp.eq,
        f.fp.ilf,
        f.fp.eif,
        f.fp.complexity,
        f.story_points,
        f.bottomup.minutes,
        f.bottomup.tokens_in,
        f.bottomup.tokens_out,
      ),
    );
    // 機能の行のあとに入れる（上の unshift で、機能の行は先頭に集まる）
    statements.push(sizeHistory(env, id, versionId, now, f));
  }
  if (statements.length > 0) await env.DB.batch(statements);
  return ids;
}

/** これまでのコミットを機能に対応づける上限（入れる前に取り込んだものを含む。ADR 0027） */
export const BACKFILL_LINK_COMMITS = 1000;
/** これまでの Issue・PR を機能に対応づける上限（それぞれ） */
export const BACKFILL_LINK_TASKS = 300;
/** 1つの仕事で対応づけるコミットの数（link.ts の上限と同じ） */
export const COMMITS_PER_JOB = 50;

/** コミットを、1つの仕事で対応づけられる数ずつに分けた仕事にする */
export function linkCommitJobs(projectId: string, shas: string[]): Job[] {
  const jobs: Job[] = [];
  for (let i = 0; i < shas.length; i += COMMITS_PER_JOB) jobs.push({ type: "link_commits", projectId, shas: shas.slice(i, i + COMMITS_PER_JOB) });
  return jobs;
}

/**
 * WBS ができたら（または、もう WBS があるリポジトリを取り込み直したら）、これまでのブランチ・コミット・Issue・PR を機能に対応づける仕事を積む。
 * まだ対応づけていないものだけ。コミットは新しいものから
 */
export async function queueBackfillLinks(env: Env, projectId: string): Promise<void> {
  const [branches, commits, issues, pulls] = await Promise.all([
    all<{ branch: string }>(env.DB, "SELECT DISTINCT branch FROM sessions WHERE project_id = ? AND branch IS NOT NULL ORDER BY branch LIMIT 50", projectId),
    all<{ sha: string }>(
      env.DB,
      `SELECT r.sha FROM commit_refs r
        WHERE r.project_id = ? AND NOT EXISTS (SELECT 1 FROM commit_feature_links l WHERE l.project_id = r.project_id AND l.sha = r.sha)
        ORDER BY COALESCE(r.committed_at, r.pushed_at) DESC LIMIT ?`,
      projectId,
      BACKFILL_LINK_COMMITS,
    ),
    all<{ number: number }>(
      env.DB,
      `SELECT i.number FROM issues i
        WHERE i.project_id = ? AND NOT EXISTS (SELECT 1 FROM task_feature_links t WHERE t.project_id = i.project_id AND t.kind = 'issue' AND t.number = i.number)
        ORDER BY i.number DESC LIMIT ?`,
      projectId,
      BACKFILL_LINK_TASKS,
    ),
    all<{ number: number }>(
      env.DB,
      `SELECT p.number FROM pull_requests p
        WHERE p.project_id = ? AND NOT EXISTS (SELECT 1 FROM task_feature_links t WHERE t.project_id = p.project_id AND t.kind = 'pr' AND t.number = p.number)
        ORDER BY p.number DESC LIMIT ?`,
      projectId,
      BACKFILL_LINK_TASKS,
    ),
  ]);
  const jobs: Job[] = branches.map((b) => ({ type: "link_branch", projectId, branch: b.branch }));
  jobs.push(...linkCommitJobs(projectId, commits.map((c) => c.sha)));
  for (const x of issues) jobs.push({ type: "link_task", projectId, kind: "issue", number: x.number });
  for (const x of pulls) jobs.push({ type: "link_task", projectId, kind: "pr", number: x.number });
  for (let i = 0; i < jobs.length; i += 100) await env.JOBS.sendBatch(jobs.slice(i, i + 100).map((body) => ({ body })));
}

/** 古い対応づけ（コミット全体で1つの機能）を、ファイルごとの判定でやり直す1日あたりの数（ADR 0030 §2） */
export const RELINK_COMMITS_PER_DAY = 200;

/**
 * 毎日の記録のときに呼ぶ。新しいものから、次のコミットを対応づける仕事を積む
 * - まだ機能に対応づけていないコミット（Jev の月の上限を超えた、仕事が途中で捨てられた、などで取りこぼしたもの）
 * - ファイルごとの判定の版が古いコミット（やり直す）
 */
export async function queueRelinkCommits(env: Env, projectId: string): Promise<void> {
  const missing = await all<{ sha: string }>(
    env.DB,
    `SELECT r.sha FROM commit_refs r
      WHERE r.project_id = ? AND NOT EXISTS (SELECT 1 FROM commit_feature_links l WHERE l.project_id = r.project_id AND l.sha = r.sha)
      ORDER BY COALESCE(r.committed_at, r.pushed_at) DESC LIMIT ?`,
    projectId,
    RELINK_COMMITS_PER_DAY,
  );
  const commits = await all<{ sha: string }>(
    env.DB,
    `SELECT l.sha FROM commit_feature_links l LEFT JOIN commit_refs r ON r.project_id = l.project_id AND r.sha = l.sha
      WHERE l.project_id = ? AND (l.split_version IS NULL OR l.split_version <> ?)
      ORDER BY COALESCE(r.committed_at, l.committed_at) DESC LIMIT ?`,
    projectId,
    JEV_SPLIT_VERSION,
    RELINK_COMMITS_PER_DAY,
  );
  const jobs = [...linkCommitJobs(projectId, missing.map((c) => c.sha)), ...linkCommitJobs(projectId, commits.map((c) => c.sha))];
  for (let i = 0; i < jobs.length; i += 100) await env.JOBS.sendBatch(jobs.slice(i, i + 100).map((body) => ({ body })));
}

/** そのコミットで読ませる文書を、AI を使わずにコードで選ぶ（WBS の作成と FP の数え直しで同じ選び方。ADR 0035） */
export async function selectedDocs(ctx: RepoContext, sha: string): Promise<ReturnType<typeof selectDocs>> {
  const tree = (await (await ghFetch(ctx.token, `/repos/${ctx.fullName}/git/trees/${sha}?recursive=1`)).json()) as { tree: { path: string; type: string; size?: number }[] };
  const entries: TreeEntry[] = tree.tree.filter((e) => e.type === "blob").map((e) => ({ path: e.path, size: e.size ?? 0 }));
  const candidates = pathCandidates(entries);
  const docs = await Promise.all(candidates.map(async (c) => ({ path: c.path, text: await readFile(ctx, c.path, sha), pathScore: c.pathScore })));
  return selectDocs(docs);
}

/** 最初の WBS を作る */
export async function buildWbs(env: Env, projectId: string, versionId: string, now: string): Promise<void> {
  const v = await first<{ status: string }>(env.DB, "SELECT status FROM wbs_versions WHERE id = ?", versionId);
  if (v?.status !== "queued") return;
  const finish = async (status: string, fields: Record<string, string | number | null> = {}): Promise<void> => {
    await run(
      env.DB,
      `UPDATE wbs_versions SET status = ?, ${Object.keys(fields).map((k) => `${k} = ?`).concat("created_at = created_at").join(", ")} WHERE id = ?`,
      status,
      ...Object.values(fields),
      versionId,
    );
  };
  if (!estimatesEnabled(env)) return finish("disabled");
  // 今月の上限を超えていたら作らない（次のセッションで、24時間後に作り直す）
  if (!(await withinAiBudget(env, projectId, now, "openai"))) return finish("failed", { error_kind: "budget" });

  const ctx = await repoContext(env, projectId);
  if (ctx === null) return finish("failed", { error_kind: "no_project" });
  try {
    const head = await headInfo(ctx);
    const sha = head.sha;
    // 前に見つからなかったときと同じコミットで、探し方も同じなら、結果も同じ。探さずに、この版を消す（記録を増やさない）。
    // 探し直しの間隔を数えるために、探し直した日時だけ前の版に残す
    const lastSkipped = await first<{ id: string }>(
      env.DB,
      `SELECT id FROM wbs_versions WHERE project_id = ? AND kind = 'initial' AND status = 'skipped' AND source_commit_sha = ? AND discover_rules_version = ?
        ORDER BY created_at DESC LIMIT 1`,
      projectId,
      sha,
      DISCOVER_RULES_VERSION,
    );
    if (lastSkipped !== null) {
      await run(env.DB, "UPDATE wbs_versions SET searched_at = ? WHERE id = ?", now, lastSkipped.id);
      await run(env.DB, "DELETE FROM wbs_versions WHERE id = ? AND status = 'queued'", versionId);
      return;
    }
    await saveRepoInfo(env, projectId, head.repo, now);
    const sel = await selectedDocs(ctx, sha);
    const fingerprint = await selectionFingerprint(sel.docs);
    const pathHashes = JSON.stringify(await Promise.all(sel.docs.map((d) => hashPath(ctx, d.path))));
    const meta = {
      source_commit_sha: sha,
      source_committed_at: head.committedAt,
      docs_count: sel.docs.length,
      docs_bytes: sel.docs.reduce((a, d) => a + new TextEncoder().encode(d.text).length, 0),
      docs_chars: sel.docs.reduce((a, d) => a + [...d.text].length, 0),
      docs_fingerprint: fingerprint,
      discover_rules_version: DISCOVER_RULES_VERSION,
      docs_path_hashes: pathHashes,
    };
    if (sel.empty) return finish("skipped", { ...meta, error_kind: "no_docs" });

    const docsForAi: SourceDoc[] = sel.docs.map((d) => ({ path: d.path, text: d.text }));
    const { value, modelId } = await askJson(
      env,
      projectId,
      { instructions: INSTRUCTIONS, docs: docsForAi, prompt: BUILD_PROMPT, cacheKey: `wbs:${projectId}`, schema: WBS_JSON_SCHEMA },
      (v) => wbsOutputSchema.parse(v),
      now,
      { purpose: "wbs", versionId },
    );
    await insertFeatures(env, projectId, versionId, value.features, 1, now);
    await finish("ok", { ...meta, model_id: modelId });
    await queueBackfillLinks(env, projectId);
    // FP を IFPUG の手順で別に数え直す（ADR 0035）
    await queueFpMeasure(env, projectId, "initial", now);
  } catch (err) {
    const kind = err instanceof LlmError ? `llm_${err.status}` : err instanceof Error ? err.message.slice(0, 40) : "unknown";
    await finish("failed", { error_kind: kind });
  }
}

/**
 * 既定のブランチへの push を受けたときに呼ぶ。WBS があれば、1時間後に差分を見る仕事を積む。
 * その間にまた push があれば、前の仕事は何もせずに終わる（最後の1回だけが読み込む）。
 */
export async function scheduleWbsUpdate(env: Env, projectId: string, headCommit: string, now: string): Promise<void> {
  const ok = await first<{ id: string }>(env.DB, "SELECT id FROM wbs_versions WHERE project_id = ? AND status = 'ok' LIMIT 1", projectId);
  if (ok === null) return;
  await run(
    env.DB,
    `INSERT INTO wbs_pending (project_id, last_push_at, head_sha) VALUES (?, ?, ?)
     ON CONFLICT (project_id) DO UPDATE SET last_push_at = excluded.last_push_at, head_sha = excluded.head_sha`,
    projectId,
    now,
    headCommit,
  );
  const job: Job = { type: "wbs_update", projectId, pushedAt: now };
  await env.JOBS.send(job, { delaySeconds: UPDATE_DEBOUNCE_SECONDS });
}

async function nextTrackedHashes(ctx: RepoContext, before: Set<string>, changes: DocChange[]): Promise<string[]> {
  const drop = new Set(
    await Promise.all(
      changes.flatMap((c) => (c.status === "removed" ? [c.path] : c.status === "renamed" && c.previousPath !== null ? [c.previousPath] : [])).map((p) => hashPath(ctx, p)),
    ),
  );
  const add = await Promise.all(changes.filter((c) => c.status !== "removed").map((c) => hashPath(ctx, c.path)));
  return [...new Set([...[...before].filter((h) => !drop.has(h)), ...add])];
}

/** 要件定義書の差分だけを読ませて、機能の一覧を直す */
export async function updateWbs(env: Env, projectId: string, pushedAt: string, now: string): Promise<void> {
  const pending = await first<{ last_push_at: string; head_sha: string }>(env.DB, "SELECT last_push_at, head_sha FROM wbs_pending WHERE project_id = ?", projectId);
  // この後にまた push があった：その分の仕事に任せる
  if (pending === null || pending.last_push_at !== pushedAt) return;
  await run(env.DB, "DELETE FROM wbs_pending WHERE project_id = ?", projectId);
  const headSha = pending.head_sha;
  if (!estimatesEnabled(env)) return recordCheck(env, projectId, now, "disabled", { headSha });
  if (!(await withinAiBudget(env, projectId, now, "openai"))) return recordCheck(env, projectId, now, "over_budget", { headSha });

  const prev = await first<{ id: string; source_commit_sha: string | null; docs_path_hashes: string }>(
    env.DB,
    "SELECT id, source_commit_sha, docs_path_hashes FROM wbs_versions WHERE project_id = ? AND status = 'ok' ORDER BY created_at DESC LIMIT 1",
    projectId,
  );
  if (prev?.source_commit_sha == null) return recordCheck(env, projectId, now, "no_wbs", { headSha });
  if (prev.source_commit_sha === pending.head_sha) return recordCheck(env, projectId, now, "same_commit", { headSha });
  const ctx = await repoContext(env, projectId);
  if (ctx === null) return recordCheck(env, projectId, now, "no_repo", { headSha });

  const compare = (await (
    await ghFetch(ctx.token, `/repos/${ctx.fullName}/compare/${prev.source_commit_sha}...${pending.head_sha}`)
  ).json()) as { files?: CompareFile[]; commits?: { sha: string; commit?: { committer?: { date?: string } } }[] };
  const files = compare.files ?? [];
  // 前に読んだ文書のパス（ハッシュ）と照らし合わせる
  const trackedHashes = new Set(JSON.parse(prev.docs_path_hashes) as string[]);
  const tracked = new Set<string>();
  for (const f of files) {
    for (const p of [f.filename, f.previous_filename].filter((x): x is string => x !== undefined)) {
      if (trackedHashes.has(await hashPath(ctx, p))) tracked.add(p);
    }
  }
  // 新しく追加された文書は、最初の WBS と同じ基準（パスと中身の点数）で選ぶ。パスで候補になったものだけ中身を取る
  const candidates = files
    .filter((f) => (f.status === "added" || f.status === "renamed") && !tracked.has(f.filename) && (scorePath({ path: f.filename, size: 1000 }) ?? 0) > 0)
    .slice(0, MAX_NEW_DOC_READS);
  const newDocs = new Set<string>();
  for (const f of candidates) {
    const text = await readFile(ctx, f.filename, pending.head_sha).catch(() => null);
    if (text !== null && isRequirementsDoc(f.filename, text)) newDocs.add(f.filename);
  }
  const changes = docChanges(files, tracked, (path) => newDocs.has(path));
  const counts = { headSha, filesChanged: files.length, docChanges: changes.length, newDocCandidates: candidates.length, newDocs: newDocs.size };
  // 文書に変更がない：何も読まない
  if (changes.length === 0) return recordCheck(env, projectId, now, "no_doc_changes", counts);

  const withPatch: (DocChange & { patch: string })[] = await Promise.all(
    changes.map(async (c) => {
      if (c.patch !== null) return { ...c, patch: c.patch };
      if (c.status === "removed") return { ...c, patch: "（ファイルが削除されました）" };
      // 比較 API が差分を返さなかった：前後の中身からコードで作る
      const after = await readFile(ctx, c.path, pending.head_sha);
      const before = c.status === "added" ? "" : await readFile(ctx, c.previousPath ?? c.path, prev.source_commit_sha ?? "").catch(() => "");
      return { ...c, patch: lineDiff(before, after) };
    }),
  );

  const current = await all<{ id: string; ordinal: number; name_enc: string; description_enc: string | null }>(
    env.DB,
    "SELECT id, ordinal, name_enc, description_enc FROM wbs_features WHERE project_id = ? AND removed_at IS NULL ORDER BY ordinal",
    projectId,
  );
  const previous = await Promise.all(
    current.map(async (f) => ({
      id: f.id,
      name: await decrypt(env.ENCRYPTION_KEY, f.name_enc),
      description: f.description_enc === null ? "" : await decrypt(env.ENCRYPTION_KEY, f.description_enc),
    })),
  );

  const versionId = newId();
  // 差分の大きさ（AI に渡した差分の文字数・バイト数）と、最後のコミットの日時
  const patchText = withPatch.map((c) => c.patch).join("\n");
  const committedAt = compare.commits?.find((c) => c.sha === pending.head_sha)?.commit?.committer?.date ?? compare.commits?.at(-1)?.commit?.committer?.date ?? null;
  await run(
    env.DB,
    `INSERT INTO wbs_versions (id, project_id, created_at, source_commit_sha, docs_count, docs_bytes, open_issues_count, model_id, prompt_version,
       status, kind, discover_rules_version, docs_path_hashes, docs_chars, source_committed_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, '', ?, 'running', 'update', ?, ?, ?, ?)`,
    versionId,
    projectId,
    now,
    pending.head_sha,
    withPatch.length,
    new TextEncoder().encode(patchText).length,
    PROMPT_VERSION,
    DISCOVER_RULES_VERSION,
    // 読んだ文書の組：前の組から、削除・名前変更前のものを除き、新しく足されたものを加える
    JSON.stringify(await nextTrackedHashes(ctx, trackedHashes, withPatch)),
    [...patchText].length,
    committedAt,
  );
  try {
    const { value, modelId } = await askJson(
      env,
      projectId,
      // 差分の読み込みでは文書全体を渡さない。差分は指示の側に入れる
      { instructions: INSTRUCTIONS, docs: [], prompt: updatePrompt(previous, renderChanges(withPatch)), cacheKey: `wbs:${projectId}`, schema: UPDATE_JSON_SCHEMA },
      (v) => wbsUpdateSchema.parse(v),
      now,
      { purpose: "wbs_update", versionId },
    );
    const known = new Set(current.map((f) => f.id));
    const statements: D1PreparedStatement[] = [];
    // どの機能が足された・変わった・消えたか（文章は残さない。研究用の差分の記録）
    const change = (featureId: string, kind: "added" | "changed" | "removed") =>
      env.DB.prepare("INSERT OR IGNORE INTO wbs_version_changes (wbs_version_id, feature_id, change) VALUES (?, ?, ?)").bind(versionId, featureId, kind);
    for (const id of value.removed) {
      if (known.has(id)) statements.push(env.DB.prepare("UPDATE wbs_features SET removed_at = ? WHERE id = ? AND project_id = ?").bind(now, id, projectId), change(id, "removed"));
    }
    for (const c of value.changed) {
      if (!known.has(c.id)) continue;
      // 見積もりの変更は、研究用に前の値を feature_estimates に残してから書き換える
      statements.push(
        env.DB.prepare(
          `INSERT OR IGNORE INTO feature_estimates (feature_id, method, gamma_version_id, est_tokens_in, est_tokens_out, before_start, estimated_at)
           SELECT id, 'bottomup', NULL, bottomup_tokens_in, bottomup_tokens_out, 0, ? FROM wbs_features WHERE id = ?`,
        ).bind(now, c.id),
        // 前の見積もりの工数（分）も残す（INSERT OR IGNORE のあとに、その行へ入れる）
        env.DB.prepare("UPDATE feature_estimates SET est_minutes = (SELECT bottomup_minutes FROM wbs_features WHERE id = ?) WHERE feature_id = ? AND method = 'bottomup' AND estimated_at = ?").bind(c.id, c.id, now),
        change(c.id, "changed"),
        env.DB.prepare(
          `UPDATE wbs_features SET name_enc = ?, description_enc = ?, domain = ?, fp_ei = ?, fp_eo = ?, fp_eq = ?, fp_ilf = ?, fp_eif = ?,
             fp_complexity = ?, story_points = ?, bottomup_minutes = ?, bottomup_tokens_in = ?, bottomup_tokens_out = ? WHERE id = ? AND project_id = ?`,
        ).bind(
          await encrypt(env.ENCRYPTION_KEY, c.name),
          await encrypt(env.ENCRYPTION_KEY, c.description),
          c.domain,
          c.fp.ei,
          c.fp.eo,
          c.fp.eq,
          c.fp.ilf,
          c.fp.eif,
          c.fp.complexity,
          c.story_points,
          c.bottomup.minutes,
          c.bottomup.tokens_in,
          c.bottomup.tokens_out,
          c.id,
          projectId,
        ),
        sizeHistory(env, c.id, versionId, now, c),
      );
    }
    if (statements.length > 0) await env.DB.batch(statements);
    const maxOrdinal = current.reduce((m, f) => Math.max(m, f.ordinal), 0);
    const added = await insertFeatures(env, projectId, versionId, value.added.slice(0, Math.max(0, MAX_FEATURES - current.length)), maxOrdinal + 1, now);
    if (added.length > 0) await env.DB.batch(added.map((id) => change(id, "added")));
    await run(env.DB, "UPDATE wbs_versions SET status = 'ok', model_id = ? WHERE id = ?", modelId, versionId);
    await recordCheck(env, projectId, now, "updated", { ...counts, versionId });
    await queueFpMeasure(env, projectId, "update", now);
  } catch (err) {
    const kind = err instanceof LlmError ? `llm_${err.status}` : err instanceof Error ? err.message.slice(0, 40) : "unknown";
    await run(env.DB, "UPDATE wbs_versions SET status = 'failed', error_kind = ? WHERE id = ?", kind, versionId);
    await recordCheck(env, projectId, now, "failed", { ...counts, versionId });
  }
}
