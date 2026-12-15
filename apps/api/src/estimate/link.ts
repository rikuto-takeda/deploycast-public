/**
 * 作業を機能に対応づける（ADR 0011 §2、ADR 0012 §2）。TypeSafe AI の Jev で判定し、文章はその場で捨てる。
 * - コミット：メッセージと変更したファイルのパス（GitHub から取る。キューにはコミットハッシュだけを入れる）。仕上げらしさも聞く。
 *   ファイルごとにも機能を聞き、機能ごとの実質の行数を残す（1つのコミットを複数の機能に分ける。ADR 0030 §2）
 * - ブランチ：名前（sessions.branch に保存しているもの。ADR 0004）
 * - Issue・PR：タイトルと本文（GitHub から取る）
 */
import { all, first, run } from "../db.ts";
import { ghFetch, installationToken } from "../github/client.ts";
import { decrypt } from "../lib/crypto.ts";
import { isExcludedFile, TAXONOMY_VERSION, UNCLASSIFIED } from "@deploycast/shared";
import { type FeatureOption, JEV_CLASSIFY_VERSION, JEV_SPLIT_VERSION, type LinkResult, linkToFeature, type LinkState } from "../llm/jev.ts";
import { withinAiBudget } from "../llm/budget.ts";
import { recordLlmUsage } from "../llm/usage.ts";

/** 1回の仕事で対応づけるコミットの数（GitHub と Jev の呼び出しを抑える） */
const MAX_COMMITS_PER_JOB = 50;
/** Jev に渡すファイルのパスの数 */
const MAX_FILES = 50;
/** ファイルごとに機能を聞く数（行数の多いものから）。残りはコミット全体の機能に数える */
export const MAX_FILE_QUESTIONS = 40;

interface CommitFile {
  filename: string;
  additions?: number;
  deletions?: number;
}

/**
 * 機能ごとの実質の行数（ロックファイルなどを除く）。asked はファイルごとに機能を聞いたファイル、keys はその答え。
 * 聞かなかった・答えがなかったファイルは、コミット全体の機能（commitKey）に数える。null の機能は共通の土台など
 */
export function featureLinesOf(
  asked: readonly CommitFile[],
  keys: readonly (string | null | undefined)[],
  rest: readonly CommitFile[],
  commitKey: string | null,
): { featureId: string | null; lines: number; files: number }[] {
  const by = new Map<string | null, { lines: number; files: number }>();
  const add = (f: string | null, file: CommitFile) => {
    const row = by.get(f) ?? { lines: 0, files: 0 };
    row.lines += Math.max(1, (file.additions ?? 0) + (file.deletions ?? 0));
    row.files += 1;
    by.set(f, row);
  };
  asked.forEach((file, i) => {
    const k = keys[i];
    add(k === undefined ? commitKey : k, file);
  });
  for (const file of rest) add(commitKey, file);
  return [...by.entries()].map(([featureId, r]) => ({ featureId, ...r })).sort((a, b) => b.lines - a.lines || String(a.featureId).localeCompare(String(b.featureId)));
}

export function linkingEnabled(env: Env): boolean {
  return env.ESTIMATES !== "off" && (env.TYPESAFE_API_KEY ?? "") !== "";
}

async function featureOptions(env: Env, projectId: string): Promise<FeatureOption[]> {
  const rows = await all<{ id: string; name_enc: string; description_enc: string | null }>(
    env.DB,
    "SELECT id, name_enc, description_enc FROM wbs_features WHERE project_id = ? AND removed_at IS NULL ORDER BY ordinal",
    projectId,
  );
  return Promise.all(
    rows.map(async (r) => ({
      key: r.id,
      description: `${await decrypt(env.ENCRYPTION_KEY, r.name_enc)}${r.description_enc === null ? "" : `：${await decrypt(env.ENCRYPTION_KEY, r.description_enc)}`}`,
    })),
  );
}

async function repo(env: Env, projectId: string): Promise<{ token: string; fullName: string } | null> {
  const p = await first<{ full_name: string; installation_id: number }>(env.DB, "SELECT full_name, installation_id FROM projects WHERE id = ? AND removed_at IS NULL", projectId);
  return p === null ? null : { token: await installationToken(env, p.installation_id), fullName: p.full_name };
}

async function judge(env: Env, projectId: string, state: LinkState, features: FeatureOption[], now: string, withFinishing = false, classify = false, files: readonly string[] = []) {
  if (!(await withinAiBudget(env, projectId, now, "jev"))) return null;
  const r = await linkToFeature(env.TYPESAFE_API_KEY, state, features, withFinishing, classify, files);
  await recordLlmUsage(env.DB, {
    projectId,
    purpose: classify ? "link_classify" : "link",
    modelId: r.modelId,
    inputTokens: r.inputTokens,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costMicro: r.costMicro,
    createdAt: now,
  });
  return r;
}

export async function linkCommits(env: Env, projectId: string, shas: readonly string[], now: string): Promise<void> {
  if (!linkingEnabled(env) || shas.length === 0) return;
  const features = await featureOptions(env, projectId);
  if (features.length === 0) return;
  // ファイルごとの判定の済んだものだけ飛ばす（古い対応づけはやり直す）
  const done = new Set(
    (
      await all<{ sha: string }>(
        env.DB,
        `SELECT sha FROM commit_feature_links WHERE project_id = ? AND split_version = ? AND sha IN (${shas.map(() => "?").join(",")})`,
        projectId,
        JEV_SPLIT_VERSION,
        ...shas,
      )
    ).map((r) => r.sha),
  );
  const todo = shas.filter((s) => !done.has(s)).slice(0, MAX_COMMITS_PER_JOB);
  if (todo.length === 0) return;
  const r = await repo(env, projectId);
  if (r === null) return;
  for (const sha of todo) {
    const c = (await (await ghFetch(r.token, `/repos/${r.fullName}/commits/${sha}`)).json()) as {
      commit: { message: string; committer?: { date?: string }; author?: { date?: string } };
      files?: CommitFile[];
    };
    // 実質のファイルが2つ以上あれば、行数の多いものからファイルごとに機能を聞く
    const counted = (c.files ?? []).filter((f) => !isExcludedFile(f.filename)).sort((a, b) => (b.additions ?? 0) + (b.deletions ?? 0) - ((a.additions ?? 0) + (a.deletions ?? 0)));
    const asked = counted.length >= 2 ? counted.slice(0, MAX_FILE_QUESTIONS) : [];
    const result = await judge(
      env,
      projectId,
      { message: c.commit.message.slice(0, 4000), files: (c.files ?? []).slice(0, MAX_FILES).map((f) => f.filename) },
      features,
      now,
      true,
      false,
      asked.map((f) => f.filename),
    );
    if (result === null) return; // 今月の上限を超えた
    const lines = featureLinesOf(asked, result.fileKeys, counted.slice(asked.length), result.featureKey);
    // コミットの機能は、行数の一番多い機能（どの機能のファイルもなければ、コミット全体で選んだ機能）
    const main = lines.find((l) => l.featureId !== null)?.featureId ?? result.featureKey;
    await env.DB.batch([
      env.DB.prepare(
        `INSERT OR REPLACE INTO commit_feature_links (project_id, sha, feature_id, confidence, finishing, committed_at, model_id, linked_at, split_version)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(projectId, sha, main, result.confidence, result.finishing, c.commit.committer?.date ?? c.commit.author?.date ?? null, result.modelId, now, JEV_SPLIT_VERSION),
      env.DB.prepare("DELETE FROM commit_feature_lines WHERE project_id = ? AND sha = ?").bind(projectId, sha),
      ...lines.map((l) =>
        env.DB.prepare("INSERT INTO commit_feature_lines (project_id, sha, feature_id, lines, files) VALUES (?, ?, ?, ?, ?)").bind(projectId, sha, l.featureId, l.lines, l.files),
      ),
    ]);
  }
}

export async function linkBranch(env: Env, projectId: string, branch: string, now: string): Promise<void> {
  if (!linkingEnabled(env)) return;
  const exists = await first<{ branch: string }>(env.DB, "SELECT branch FROM branch_feature_links WHERE project_id = ? AND branch = ?", projectId, branch);
  if (exists !== null) return;
  const features = await featureOptions(env, projectId);
  if (features.length === 0) return;
  const result = await judge(env, projectId, { branch }, features, now);
  if (result === null) return;
  await run(
    env.DB,
    "INSERT OR REPLACE INTO branch_feature_links (project_id, branch, feature_id, confidence, model_id, linked_at) VALUES (?, ?, ?, ?, ?, ?)",
    projectId,
    branch,
    result.featureKey,
    result.confidence,
    result.modelId,
    now,
  );
}

export async function linkTask(env: Env, projectId: string, kind: "issue" | "pr", number: number, now: string): Promise<void> {
  if (!linkingEnabled(env)) return;
  const version = await first<{ id: string }>(env.DB, "SELECT id FROM wbs_versions WHERE project_id = ? AND status = 'ok' ORDER BY created_at DESC LIMIT 1", projectId);
  if (version === null) return;
  const features = await featureOptions(env, projectId);
  if (features.length === 0) return;
  const r = await repo(env, projectId);
  if (r === null) return;
  const item = (await (await ghFetch(r.token, `/repos/${r.fullName}/${kind === "issue" ? "issues" : "pulls"}/${number}`)).json()) as { title: string; body: string | null };
  const result = await judge(env, projectId, { title: item.title, body: (item.body ?? "").slice(0, 8000) }, features, now, false, true);
  if (result === null) return;
  await recordClassification(env.DB, projectId, kind, number, result, now);
  await run(
    env.DB,
    `INSERT OR REPLACE INTO task_feature_links (project_id, kind, number, wbs_version_id, feature_id, confidence, model_id, prompt_version, linked_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'jev-choice-1', ?)`,
    projectId,
    kind,
    number,
    version.id,
    result.featureKey,
    result.confidence,
    result.modelId,
    now,
  );
}

/** Jev の判定がこれ以上の確信度なら、ルールで決まらなかった種類・分野を埋める */
export const CLASSIFY_MIN_CONFIDENCE = 0.6;

/**
 * 分類の高度化（要件定義書 §4.1.4。フェーズ5）。ルールの判定と Jev の判定を両方残し（比べて、ルールの正しさを測るため）、
 * ルールで決まらなかったもの（グレーゾーン）だけ、確信度が高い Jev の値で埋める
 */
async function recordClassification(db: D1Database, projectId: string, kind: "issue" | "pr", number: number, r: LinkResult, now: string): Promise<void> {
  if (r.taskType === null && r.domain === null) return;
  const table = kind === "issue" ? "issues" : "pull_requests";
  const rule = await first<{ task_type: string | null; domain: string | null; taxonomy_version: string | null }>(
    db,
    `SELECT task_type, domain, taxonomy_version FROM ${table} WHERE project_id = ? AND number = ?`,
    projectId,
    number,
  );
  const ruleDomain = rule?.domain == null || rule.domain === UNCLASSIFIED ? null : rule.domain;
  const fillType = rule !== null && rule.task_type === null && r.taskType !== null && r.taskType.confidence >= CLASSIFY_MIN_CONFIDENCE;
  const fillDomain = rule !== null && ruleDomain === null && r.domain !== null && r.domain.confidence >= CLASSIFY_MIN_CONFIDENCE;
  await db.batch([
    ...(rule === null
      ? []
      : [
          db
            .prepare(
              `INSERT OR REPLACE INTO task_classifications (project_id, kind, number, source, task_type, task_type_confidence, domain, domain_confidence, model_id, version, classified_at)
               VALUES (?, ?, ?, 'rule', ?, NULL, ?, NULL, NULL, ?, ?)`,
            )
            .bind(projectId, kind, number, rule.task_type, ruleDomain, rule.taxonomy_version ?? TAXONOMY_VERSION, now),
        ]),
    db
      .prepare(
        `INSERT OR REPLACE INTO task_classifications (project_id, kind, number, source, task_type, task_type_confidence, domain, domain_confidence, model_id, version, classified_at)
         VALUES (?, ?, ?, 'jev', ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(projectId, kind, number, r.taskType?.value ?? null, r.taskType?.confidence ?? null, r.domain?.value ?? null, r.domain?.confidence ?? null, r.modelId, JEV_CLASSIFY_VERSION, now),
    ...(fillType || fillDomain
      ? [
          db
            .prepare(
              `UPDATE ${table} SET task_type = CASE WHEN ? THEN ? ELSE task_type END,
                 domain = CASE WHEN ? THEN ? ELSE domain END,
                 taxonomy_version = CASE WHEN ? THEN ? ELSE taxonomy_version END,
                 classified_by = 'jev'
               WHERE project_id = ? AND number = ?`,
            )
            .bind(fillType ? 1 : 0, r.taskType?.value ?? null, fillDomain ? 1 : 0, r.domain?.value ?? null, fillDomain ? 1 : 0, TAXONOMY_VERSION, projectId, number),
        ]
      : []),
  ]);
}
