/**
 * 送信データ（累計スナップショット）を D1 に保存する。
 * - 同じセッションは recordedAt が新しいときだけ上書きする（取りこぼし・再送・順序の入れ替わりに強い）
 * - parse_failed のトークン数・コストは NULL。単価が分からないモデルを含む場合もコストは NULL（0 にしない）。
 *   ただし、前に読めていた使用量（セッション・モデルごと・ターンごと）は、あとから読めなかったもので上書きしない
 *   （PC の transcript が消えた・圧縮された、などで後半だけ読めないことがあるため）
 * - 行数の多い子テーブルは json_each で1文にまとめ、D1 の1回あたりのクエリ数上限に収める
 * - 開始時刻は早いほうを残し、送られてきたプロンプトより前のプロンプト・申告の記録は消さない。
 *   PC の記録の置き場所が変わるなどして、セッションの途中からの記録しか届かなくても、それまでの記録を失わないため（ADR 0028）
 */
import {
  activeSeconds,
  costMicroUsd,
  DEFAULT_IDLE_THRESHOLD_SECONDS,
  type SessionSnapshot,
} from "@deploycast/shared";
import { all, first } from "../db.ts";

export type SaveResult = "saved" | "stale" | "foreign";

export async function saveSnapshot(
  db: D1Database,
  s: SessionSnapshot,
  owner: { userId: string; apiKeyId: string },
  receivedAt: string,
): Promise<SaveResult> {
  const existing = await first<{ user_id: string; recorded_at: string; usage_status: string }>(
    db,
    "SELECT user_id, recorded_at, usage_status FROM sessions WHERE id = ?",
    s.sessionId,
  );
  // 別のユーザーと同じセッションIDは受け付けない（他人のデータを上書きさせない）
  if (existing !== null && existing.user_id !== owner.userId) return "foreign";
  if (existing !== null && existing.recorded_at >= s.recordedAt) return "stale";

  const at = new Date(s.startedAt);
  const usage = s.usageStatus === "parse_failed" ? [] : s.usage;
  const rows = usage.map((u) => ({
    ...u,
    inferenceGeo: u.inferenceGeo ?? "",
    cost: costMicroUsd(
      {
        inputTokens: u.inputTokens,
        outputTokens: u.outputTokens,
        cacheReadTokens: u.cacheReadTokens,
        cacheWrite5mTokens: u.cacheWrite5mTokens,
        cacheWrite1hTokens: u.cacheWrite1hTokens,
      },
      u.modelId,
      at,
      { tier: u.speed, inferenceGeo: u.inferenceGeo },
    ),
  }));

  const failed = s.usageStatus === "parse_failed";
  // 前に読めていた使用量を残す（読めなかったスナップショットで消さない）
  const keepUsage = failed && existing !== null && existing.usage_status !== "parse_failed";
  const oldTurnUsage = keepUsage
    ? await all<Record<string, string | number | null>>(
        db,
        `SELECT started_at, tokens_in, tokens_out, tokens_cache_read, tokens_cache_write, requests, max_context_tokens, thinking_tokens
           FROM session_turns WHERE session_id = ? AND tokens_in IS NOT NULL`,
        s.sessionId,
      )
    : [];
  const sum = (pick: (r: (typeof rows)[number]) => number) => (failed ? null : rows.reduce((acc, r) => acc + pick(r), 0));
  const thinking = failed || rows.every((r) => r.thinkingTokens === null) ? null : rows.reduce((a, r) => a + (r.thinkingTokens ?? 0), 0);
  const cost = failed || rows.some((r) => r.cost === null) ? null : rows.reduce((a, r) => a + (r.cost ?? 0), 0);

  const projectId =
    s.repoHmac === null
      ? null
      : ((await first<{ project_id: string }>(
          db,
          "SELECT project_id FROM user_repo_access WHERE user_id = ? AND repo_hmac = ?",
          owner.userId,
          s.repoHmac,
        ))?.project_id ?? null);

  // truncated は D1 に 0/1 で入れる
  const stats = (s.commitStats ?? []).map((c) => ({ ...c, truncated: c.truncated ? 1 : 0 }));
  const del = (table: string) => db.prepare(`DELETE FROM ${table} WHERE session_id = ?`).bind(s.sessionId);
  // 送られてきた最初のプロンプトより前の記録は残し、そのあとに続けて番号をふる
  const firstTurnAt = s.turns.reduce<string | null>((min, t) => (min === null || t.startedAt < min ? t.startedAt : min), null);
  const kept =
    existing === null || firstTurnAt === null
      ? { turns: 0, marks: 0 }
      : ((await first<{ turns: number; marks: number }>(
          db,
          `SELECT (SELECT COUNT(*) FROM session_turns WHERE session_id = ?1 AND started_at < ?2) AS turns,
                  (SELECT COUNT(*) FROM session_feature_marks WHERE session_id = ?1 AND at < ?2) AS marks`,
          s.sessionId,
          firstTurnAt,
        )) ?? { turns: 0, marks: 0 });
  const delFrom = (table: string, col: string) =>
    firstTurnAt === null
      ? del(table)
      : db.prepare(`DELETE FROM ${table} WHERE session_id = ? AND ${col} >= ?`).bind(s.sessionId, firstTurnAt);

  await db.batch([
    db
      .prepare(
        `INSERT INTO sessions (id, user_id, api_key_id, project_id, repo_hmac, tool_name, tool_version, model_id,
           started_at, ended_at, end_reason, start_source, branch, head_commit, files_changed, lines_added, lines_deleted,
           tool_calls, tool_errors, user_turns, usage_status, tokens_in, tokens_out, tokens_cache_read,
           tokens_cache_write_5m, tokens_cache_write_1h, tokens_thinking, cost_microusd_equiv, active_seconds,
           idle_threshold_seconds, failure_count, recorded_at, received_at, observed_from)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET
           api_key_id = excluded.api_key_id, project_id = COALESCE(sessions.project_id, excluded.project_id),
           repo_hmac = excluded.repo_hmac, tool_version = excluded.tool_version, model_id = excluded.model_id,
           started_at = MIN(sessions.started_at, excluded.started_at), ended_at = excluded.ended_at, end_reason = excluded.end_reason,
           start_source = excluded.start_source, branch = excluded.branch, head_commit = excluded.head_commit,
           files_changed = excluded.files_changed, lines_added = excluded.lines_added, lines_deleted = excluded.lines_deleted,
           tool_calls = excluded.tool_calls, tool_errors = excluded.tool_errors, user_turns = excluded.user_turns,
           -- 前に読めていた使用量は、読めなかったスナップショットで消さない
           usage_status = CASE WHEN excluded.usage_status = 'parse_failed' AND sessions.usage_status <> 'parse_failed' THEN sessions.usage_status ELSE excluded.usage_status END,
           tokens_in = CASE WHEN excluded.usage_status = 'parse_failed' AND sessions.usage_status <> 'parse_failed' THEN sessions.tokens_in ELSE excluded.tokens_in END,
           tokens_out = CASE WHEN excluded.usage_status = 'parse_failed' AND sessions.usage_status <> 'parse_failed' THEN sessions.tokens_out ELSE excluded.tokens_out END,
           tokens_cache_read = CASE WHEN excluded.usage_status = 'parse_failed' AND sessions.usage_status <> 'parse_failed' THEN sessions.tokens_cache_read ELSE excluded.tokens_cache_read END,
           tokens_cache_write_5m = CASE WHEN excluded.usage_status = 'parse_failed' AND sessions.usage_status <> 'parse_failed' THEN sessions.tokens_cache_write_5m ELSE excluded.tokens_cache_write_5m END,
           tokens_cache_write_1h = CASE WHEN excluded.usage_status = 'parse_failed' AND sessions.usage_status <> 'parse_failed' THEN sessions.tokens_cache_write_1h ELSE excluded.tokens_cache_write_1h END,
           tokens_thinking = CASE WHEN excluded.usage_status = 'parse_failed' AND sessions.usage_status <> 'parse_failed' THEN sessions.tokens_thinking ELSE excluded.tokens_thinking END,
           cost_microusd_equiv = CASE WHEN excluded.usage_status = 'parse_failed' AND sessions.usage_status <> 'parse_failed' THEN sessions.cost_microusd_equiv ELSE excluded.cost_microusd_equiv END,
           active_seconds = excluded.active_seconds,
           idle_threshold_seconds = excluded.idle_threshold_seconds, failure_count = excluded.failure_count,
           recorded_at = excluded.recorded_at, received_at = excluded.received_at,
           -- 見始めた時刻は早いほうを残す（ADR 0034）
           observed_from = CASE WHEN sessions.observed_from IS NULL THEN excluded.observed_from
                                WHEN excluded.observed_from IS NULL THEN sessions.observed_from
                                ELSE MIN(sessions.observed_from, excluded.observed_from) END`,
      )
      .bind(
        s.sessionId,
        owner.userId,
        owner.apiKeyId,
        projectId,
        s.repoHmac,
        s.toolName,
        s.toolVersion,
        s.modelId,
        s.startedAt,
        s.endedAt,
        s.endReason,
        s.startSource,
        s.branch,
        s.headCommit,
        s.filesChanged,
        s.linesAdded,
        s.linesDeleted,
        s.toolCalls,
        s.toolErrors,
        s.userTurns,
        s.usageStatus,
        sum((r) => r.inputTokens),
        sum((r) => r.outputTokens),
        sum((r) => r.cacheReadTokens),
        sum((r) => r.cacheWrite5mTokens),
        sum((r) => r.cacheWrite1hTokens),
        thinking,
        cost,
        activeSeconds(s.turns, DEFAULT_IDLE_THRESHOLD_SECONDS),
        DEFAULT_IDLE_THRESHOLD_SECONDS,
        s.failures.length,
        s.recordedAt,
        receivedAt,
        s.observedFrom ?? null,
      ),
    ...(keepUsage ? [] : [del("session_usage")]),
    delFrom("session_turns", "started_at"),
    del("session_commits"),
    del("model_switches"),
    del("session_failures"),
    del("commit_stats"),
    del("commit_lang_lines"),
    del("commit_rework"),
    delFrom("session_feature_marks", "at"),
    ...(keepUsage
      ? []
      : [
          db
            .prepare(
              `INSERT INTO session_usage (session_id, model_id, speed, inference_geo, tokens_in, tokens_out, tokens_cache_read,
                 tokens_cache_write_5m, tokens_cache_write_1h, tokens_thinking, requests, cost_microusd)
               SELECT ?, j.value->>'modelId', j.value->>'speed', j.value->>'inferenceGeo', j.value->>'inputTokens',
                 j.value->>'outputTokens', j.value->>'cacheReadTokens', j.value->>'cacheWrite5mTokens',
                 j.value->>'cacheWrite1hTokens', j.value->>'thinkingTokens', j.value->>'requests', j.value->>'cost'
               FROM json_each(?) j`,
            )
            .bind(s.sessionId, JSON.stringify(rows)),
        ]),
    db
      .prepare(
        // schemaVersion 2・4・5 の項目は、古い CLI からは来ないので NULL のまま入る
        `INSERT INTO session_turns (session_id, turn_index, started_at, ended_at, permission_mode, interrupted, tool_calls,
           tool_errors, tools_not_completed, permission_asks, auto_denials, tokens_in, tokens_out, tokens_cache_read,
           tokens_cache_write, requests, max_context_tokens, subagent_requests, subagent_tokens,
           command, command_arg, plan_mode, goal_active, continuations, fast_requests, effort, self_corrections, prompt_check,
           permission_wait_seconds, last_event_at, thinking_tokens, subagent_input_tokens, subagent_cache_read_tokens, subagent_output_tokens,
           compactions, auto_compactions, source)
         SELECT ?, (j.value->>'index') + ?, j.value->>'startedAt', j.value->>'endedAt', j.value->>'permissionMode',
           j.value->>'interrupted', j.value->>'toolCalls', j.value->>'toolErrors', j.value->>'toolsNotCompleted',
           j.value->>'permissionAsks', j.value->>'autoDenials', j.value->>'$.usage.inputTokens',
           j.value->>'$.usage.outputTokens', j.value->>'$.usage.cacheReadTokens', j.value->>'$.usage.cacheWriteTokens',
           j.value->>'$.usage.requests', j.value->>'$.usage.maxContextTokens', j.value->>'$.usage.subagentRequests',
           j.value->>'$.usage.subagentTokens', j.value->>'command', j.value->>'commandArg', j.value->>'planMode',
           j.value->>'goalActive', j.value->>'continuations', j.value->>'$.usage.fastRequests', j.value->>'effort',
           j.value->>'selfCorrections', j.value->>'promptCheck', j.value->>'permissionWaitSeconds', j.value->>'lastEventAt',
           j.value->>'$.usage.thinkingTokens', j.value->>'$.usage.subagentInputTokens', j.value->>'$.usage.subagentCacheReadTokens',
           j.value->>'$.usage.subagentOutputTokens', j.value->>'compactions', j.value->>'autoCompactions', j.value->>'source'
         FROM json_each(?) j`,
      )
      .bind(s.sessionId, kept.turns, JSON.stringify(s.turns)),
    // 読めなかったスナップショットで入れ直したターンに、前に読めていたターンごとの使用量を戻す（同じ開始時刻のターン）
    ...(oldTurnUsage.length === 0
      ? []
      : [
          db
            .prepare(
              `UPDATE session_turns SET
                 tokens_in = COALESCE(session_turns.tokens_in, j.value->>'tokens_in'),
                 tokens_out = COALESCE(session_turns.tokens_out, j.value->>'tokens_out'),
                 tokens_cache_read = COALESCE(session_turns.tokens_cache_read, j.value->>'tokens_cache_read'),
                 tokens_cache_write = COALESCE(session_turns.tokens_cache_write, j.value->>'tokens_cache_write'),
                 requests = COALESCE(session_turns.requests, j.value->>'requests'),
                 max_context_tokens = COALESCE(session_turns.max_context_tokens, j.value->>'max_context_tokens'),
                 thinking_tokens = COALESCE(session_turns.thinking_tokens, j.value->>'thinking_tokens')
               FROM json_each(?) j
               WHERE session_turns.session_id = ? AND session_turns.started_at = j.value->>'started_at'`,
            )
            .bind(JSON.stringify(oldTurnUsage), s.sessionId),
        ]),
    // CLI が送ったコミットを、ほかのセッションに補っていたら外す（ADR 0030 §3）
    db
      .prepare("DELETE FROM session_commits WHERE source = 'inferred' AND session_id <> ? AND sha IN (SELECT j.value FROM json_each(?) j)")
      .bind(s.sessionId, JSON.stringify(s.commits)),
    db
      .prepare("INSERT INTO session_commits (session_id, sha) SELECT ?, j.value FROM json_each(?) j WHERE true ON CONFLICT (session_id, sha) DO UPDATE SET source = 'cli'")
      .bind(s.sessionId, JSON.stringify(s.commits)),
    db
      .prepare(
        `INSERT INTO model_switches (session_id, idx, from_model, to_model, switched_at)
         SELECT ?, j.key, j.value->>'fromModel', j.value->>'toModel', j.value->>'switchedAt' FROM json_each(?) j`,
      )
      .bind(s.sessionId, JSON.stringify(s.modelSwitches)),
    db
      .prepare(
        `INSERT INTO session_failures (session_id, idx, kind, at)
         SELECT ?, j.key, j.value->>'kind', j.value->>'at' FROM json_each(?) j`,
      )
      .bind(s.sessionId, JSON.stringify(s.failures)),
    // コミットごとの手戻り（schemaVersion 3。ADR 0013）。古い CLI からは来ないので何も入らない
    db
      .prepare(
        `INSERT OR IGNORE INTO commit_stats (session_id, sha, authored_at, lines_added, lines_deleted, recent_replaced, older_replaced, truncated, rules_version, files_changed)
         SELECT ?, j.value->>'sha', j.value->>'authoredAt', j.value->>'linesAdded', j.value->>'linesDeleted', j.value->>'recentReplaced',
           j.value->>'olderReplaced', j.value->>'truncated', j.value->>'rulesVersion', j.value->>'filesChanged'
         FROM json_each(?) j`,
      )
      .bind(s.sessionId, JSON.stringify(stats)),
    // コミットごとの言語別の行数（ADR 0010 §5）。古い CLI からは来ないので何も入らない
    db
      .prepare(
        `INSERT OR IGNORE INTO commit_lang_lines (session_id, sha, language, additions, deletions)
         SELECT ?, c.value->>'sha', l.value->>'language', l.value->>'additions', l.value->>'deletions'
         FROM json_each(?) c, json_each(c.value, '$.langLines') l`,
      )
      .bind(s.sessionId, JSON.stringify(stats)),
    db
      .prepare(
        `INSERT OR IGNORE INTO commit_rework (session_id, sha, origin_sha, lines)
         SELECT ?, c.value->>'sha', o.value->>'sha', o.value->>'lines' FROM json_each(?) c, json_each(c.value, '$.origins') o`,
      )
      .bind(s.sessionId, JSON.stringify(stats)),
    // エージェントの機能の申告（schemaVersion 5。ADR 0019）。番号から機能を引けなければ feature_id は NULL
    db
      .prepare(
        `INSERT INTO session_feature_marks (session_id, idx, turn_index, feature_ordinal, feature_id, kind, at)
         SELECT ?, j.key + ?, (j.value->>'turnIndex') + ?, j.value->>'feature',
           (SELECT f.id FROM wbs_features f WHERE f.project_id = ? AND f.ordinal = j.value->>'feature' AND f.removed_at IS NULL),
           j.value->>'kind', j.value->>'at'
         FROM json_each(?) j`,
      )
      .bind(s.sessionId, kept.marks, kept.turns, projectId, JSON.stringify(s.featureMarks ?? [])),
    // やり直しの候補のプロンプトを送る設定（schemaVersion 5）
    db.prepare("UPDATE sessions SET prompt_text_enabled = ? WHERE id = ?").bind(s.promptTextEnabled === undefined ? null : s.promptTextEnabled ? 1 : 0, s.sessionId),
    // サブスクのプラン（schemaVersion 6。ADR 0022）。送られなかったとき（古い CLI・読めなかった）は前の値を残す
    db.prepare("UPDATE sessions SET subscription = COALESCE(?, subscription) WHERE id = ?").bind(s.subscription ?? null, s.sessionId),
    // CLI の版（schemaVersion 7。ADR 0033）。送られなかったとき（古い CLI）は前の値を残す
    db.prepare("UPDATE sessions SET cli_version = COALESCE(?, cli_version) WHERE id = ?").bind(s.cliVersion ?? null, s.sessionId),
  ]);
  // リポジトリ全体の言語ごとの行数（ADR 0010 §1）。同じコミットの同じ言語は1行だけ。
  // 新しい規則で数え直したものだけ上書きする（前の規則では、サブフォルダの中しか数えていないことがあった。ADR 0029）
  const lines = s.repoLines;
  if (lines != null && s.repoHmac !== null && lines.languages.length > 0) {
    await db.batch(
      lines.languages.map((l) =>
        db
          .prepare(
            `INSERT INTO repo_snapshots (project_id, user_id, repo_hmac, taken_at, head_sha, language, files, lines, test_files, test_lines, rules_version, tool_name, tool_version, recorded_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (user_id, repo_hmac, head_sha, language) DO UPDATE SET
               project_id = excluded.project_id, taken_at = excluded.taken_at, files = excluded.files, lines = excluded.lines,
               test_files = excluded.test_files, test_lines = excluded.test_lines, rules_version = excluded.rules_version,
               tool_name = excluded.tool_name, tool_version = excluded.tool_version, recorded_at = excluded.recorded_at
             WHERE excluded.rules_version > repo_snapshots.rules_version`,
          )
          .bind(
            projectId,
            owner.userId,
            s.repoHmac,
            lines.takenAt,
            lines.headSha,
            l.language,
            l.files,
            l.lines,
            l.testFiles ?? null,
            l.testLines ?? null,
            lines.rulesVersion,
            s.toolName,
            s.toolVersion,
            receivedAt,
          ),
      ),
    );
  }
  // フレームワーク（一覧にある名前だけ。ADR 0010 §7）
  if (lines != null && projectId !== null && (lines.frameworks?.length ?? 0) > 0) {
    await db.batch(
      (lines.frameworks ?? []).map((f) =>
        db
          .prepare(
            "INSERT OR IGNORE INTO repo_frameworks (project_id, user_id, taken_at, head_sha, framework, rules_version, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
          )
          .bind(projectId, owner.userId, lines.takenAt, lines.headSha, f, lines.frameworkRulesVersion ?? "unknown", receivedAt),
      ),
    );
  }
  return "saved";
}
