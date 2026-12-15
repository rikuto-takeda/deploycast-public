/**
 * 週次サマリー（Slack）と、GitHub への書き戻し（PR へのコストのコメント）。要件定義書 §3.2・§4.4。フェーズ4
 * - どちらも、ユーザーが設定でオンにしたときだけ送る（初期値はオフ）
 * - 送るのは数字とリポジトリの名前だけ。機能の名前・Issue のタイトルは送らない
 * - メールの配信は、配信サービスを決めてから足す
 */
import { CLI_UPDATE_COMMAND, usesOldCli } from "./cli-update.ts";
import { all, first, run } from "../db.ts";
import { installationToken, ghFetch, GitHubError } from "../github/client.ts";
import { decrypt, encrypt } from "../lib/crypto.ts";
import { computeDashboard, userProjectRows } from "./dashboard-data.ts";
import { parseHiddenProjects, userFormat } from "./user-settings.ts";
import { modelLabel } from "../views/format.ts";

/** Slack の Incoming Webhook の URL か（ほかの宛先には送らない） */
export function isSlackWebhook(url: string): boolean {
  return /^https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/_-]{10,200}$/.test(url);
}

export interface NotifySettings {
  slackConfigured: boolean;
  weekly: boolean;
}

export async function getNotifySettings(env: Env, userId: string): Promise<NotifySettings> {
  const row = await first<{ slack_webhook_enc: string | null; weekly: number }>(env.DB, "SELECT slack_webhook_enc, weekly FROM notify_settings WHERE user_id = ?", userId);
  return { slackConfigured: row?.slack_webhook_enc != null, weekly: row?.weekly === 1 };
}

/** url が null なら今の URL のまま。空文字なら消す */
export async function saveNotifySettings(env: Env, userId: string, input: { slackUrl: string | null; weekly: boolean }, now: string): Promise<"ok" | "invalid_url"> {
  if (input.slackUrl !== null && input.slackUrl !== "" && !isSlackWebhook(input.slackUrl)) return "invalid_url";
  const enc = input.slackUrl === null ? undefined : input.slackUrl === "" ? null : await encrypt(env.ENCRYPTION_KEY, input.slackUrl);
  await run(
    env.DB,
    `INSERT INTO notify_settings (user_id, slack_webhook_enc, weekly, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (user_id) DO UPDATE SET slack_webhook_enc = CASE WHEN ? THEN excluded.slack_webhook_enc ELSE notify_settings.slack_webhook_enc END,
       weekly = excluded.weekly, updated_at = excluded.updated_at`,
    userId,
    enc ?? null,
    input.weekly ? 1 : 0,
    now,
    enc === undefined ? 0 : 1,
  );
  return "ok";
}

/** 週の初め（UTC の月曜日） */
export function weekStart(now: string): string {
  const d = new Date(now);
  const day = (d.getUTCDay() + 6) % 7; // 月曜日を 0 にする
  d.setUTCDate(d.getUTCDate() - day);
  return d.toISOString().slice(0, 10);
}

/** 1人分の週次サマリーの文面。動きがないリポジトリは載せない。載せるものがなければ null */
export async function weeklySummaryText(env: Env, userId: string, now: string): Promise<string | null> {
  const [projects, settings, f] = await Promise.all([
    userProjectRows(env.DB, userId),
    first<{ settings: string }>(env.DB, "SELECT settings FROM users WHERE id = ?", userId),
    userFormat(env, userId),
  ]);
  const hidden = new Set(parseHiddenProjects(settings?.settings));
  const since = Date.parse(now) - 7 * 86_400_000;
  const lines: string[] = [];
  for (const p of projects.filter((x) => !hidden.has(x.id))) {
    const d = await computeDashboard(env.DB, p, now);
    const before = [...d.daily].reverse().find((x) => Date.parse(x.date) <= since);
    const weekSpent = d.spentMicro - (before?.spentMicro ?? 0);
    const doneBefore = before?.done ?? 0;
    const doneThisWeek = (d.daily.at(-1)?.done ?? 0) - doneBefore;
    if (weekSpent <= 0 && doneThisWeek <= 0) continue;
    const parts = [`今週 ${f.money(weekSpent)}（合計 ${f.money(d.spentMicro)}）`];
    if (d.remaining.kind === "ok") parts.push(`あと${f.approx(d.remaining.value.micro)}`);
    if (d.daysLeft.kind === "ok") parts.push(`あと約${d.daysLeft.value.calendarDays}日`);
    if (d.progress.done + d.progress.open > 0) parts.push(`終わった機能 ${d.progress.done}/${d.progress.done + d.progress.open}件（今週 ${Math.max(0, doneThisWeek)}件）`);
    const top = d.models[0];
    if (top !== undefined) parts.push(`主なモデル ${modelLabel(top.modelId)}`);
    lines.push(`• ${p.full_name}：${parts.join("・")}`);
  }
  // 自動更新のない古い CLI の PC があれば、1回だけの更新をお願いする（ADR 0033 §5）。動きのない週でも、これだけは送る
  const update = (await usesOldCli(env.DB, userId, now))
    ? [`記録ツールが古い版の PC があります。その PC のターミナルで \`${CLI_UPDATE_COMMAND}\` を1回だけ実行してください。次からは自動で更新されます。`]
    : [];
  if (lines.length === 0 && update.length === 0) return null;
  const from = new Date(since + 86_400_000).toISOString().slice(5, 10).replace("-", "/");
  const to = now.slice(5, 10).replace("-", "/");
  return [`*DeployCast 週次サマリー*（${from}〜${to}）`, ...lines, ...update, ...(lines.length > 0 ? ["金額は、AI の利用量を API の料金表で換算したものです。"] : [])].join("\n");
}

async function postSlack(url: string, text: string): Promise<boolean> {
  try {
    const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) });
    return res.ok;
  } catch {
    return false;
  }
}

/** 設定画面の「テスト送信」：今週のサマリー（なければ短い確認の文）を、今すぐ1回送る */
export async function sendTestSummary(env: Env, userId: string, now: string): Promise<"sent" | "failed" | "not_configured"> {
  const row = await first<{ slack_webhook_enc: string | null }>(env.DB, "SELECT slack_webhook_enc FROM notify_settings WHERE user_id = ?", userId);
  if (row?.slack_webhook_enc == null) return "not_configured";
  const url = await decrypt(env.ENCRYPTION_KEY, row.slack_webhook_enc).catch(() => null);
  if (url === null || !isSlackWebhook(url)) return "failed";
  const text = (await weeklySummaryText(env, userId, now)) ?? "DeployCast からのテスト送信です。今週は記録がありませんでした。";
  return (await postSlack(url, text)) ? "sent" : "failed";
}

/** 毎週月曜日（UTC）の定期処理：オンにしている人に、その週の分を1回だけ送る */
export async function sendWeeklySummaries(env: Env, now: string): Promise<number> {
  if (new Date(now).getUTCDay() !== 1) return 0;
  const week = weekStart(now);
  const users = await all<{ user_id: string; slack_webhook_enc: string }>(
    env.DB,
    `SELECT n.user_id, n.slack_webhook_enc FROM notify_settings n
      WHERE n.weekly = 1 AND n.slack_webhook_enc IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM weekly_summaries w WHERE w.user_id = n.user_id AND w.week = ?)`,
    week,
  );
  let sent = 0;
  for (const u of users) {
    const url = await decrypt(env.ENCRYPTION_KEY, u.slack_webhook_enc).catch(() => null);
    const text = url === null || !isSlackWebhook(url) ? null : await weeklySummaryText(env, u.user_id, now);
    // 載せるものがない週は送らない（記録だけ残して、同じ週にもう一度計算しない）
    const ok = text === null ? null : await postSlack(url as string, text);
    await run(env.DB, "INSERT OR IGNORE INTO weekly_summaries (user_id, week, status, sent_at) VALUES (?, ?, ?, ?)", u.user_id, week, ok === null ? "skipped" : ok ? "sent" : "failed", now);
    if (ok === true) sent += 1;
  }
  return sent;
}

// GitHub への書き戻し ------------------------------------------------------------------

export async function prCommentEnabled(db: D1Database, projectId: string): Promise<boolean> {
  return (await first<{ pr_comment: number }>(db, "SELECT pr_comment FROM project_settings WHERE project_id = ?", projectId))?.pr_comment === 1;
}

export async function setPrComment(db: D1Database, projectId: string, userId: string, on: boolean, now: string): Promise<void> {
  await run(
    db,
    `INSERT INTO project_settings (project_id, pr_comment, updated_by, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (project_id) DO UPDATE SET pr_comment = excluded.pr_comment, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    projectId,
    on ? 1 : 0,
    userId,
    now,
  );
}

/** PR に結びついたセッションの合計（セッションの PR、またはブランチが PR のブランチと同じもの） */
export async function prCost(db: D1Database, projectId: string, prNumber: number): Promise<{ costMicro: number; sessions: number; activeSeconds: number; models: { modelId: string; costMicro: number }[] }> {
  const pr = await first<{ head_ref: string | null }>(db, "SELECT head_ref FROM pull_requests WHERE project_id = ? AND number = ?", projectId, prNumber);
  const sessions = await all<{ id: string; cost: number | null; active: number }>(
    db,
    `SELECT s.id, s.cost_microusd_equiv AS cost, s.active_seconds AS active FROM sessions s
      WHERE s.project_id = ? AND (s.id IN (SELECT session_id FROM session_links WHERE project_id = ? AND pr_number = ?) OR (? IS NOT NULL AND s.branch = ?))`,
    projectId,
    projectId,
    prNumber,
    pr?.head_ref ?? null,
    pr?.head_ref ?? null,
  );
  const ids = sessions.map((s) => s.id);
  const models =
    ids.length === 0
      ? []
      : await all<{ model_id: string; c: number }>(
          db,
          `SELECT model_id, SUM(COALESCE(cost_microusd, 0)) AS c FROM session_usage WHERE session_id IN (SELECT value FROM json_each(?)) GROUP BY model_id ORDER BY c DESC`,
          JSON.stringify(ids),
        );
  return {
    costMicro: sessions.reduce((a, s) => a + (s.cost ?? 0), 0),
    sessions: sessions.length,
    activeSeconds: sessions.reduce((a, s) => a + s.active, 0),
    models: models.map((m) => ({ modelId: m.model_id, costMicro: m.c })),
  };
}

export function prCommentBody(c: Awaited<ReturnType<typeof prCost>>): string {
  const usd = (m: number) => `$${(m / 1_000_000).toFixed(2)}`;
  const h = Math.floor(c.activeSeconds / 3600);
  const m = Math.round((c.activeSeconds % 3600) / 60);
  const lines = [
    `**DeployCast**：この PR の AI の利用料は **${usd(c.costMicro)}** でした（${c.sessions}回の作業、作業時間 ${h > 0 ? `${h}時間` : ""}${m}分）。`,
    ...(c.models.length > 0 ? ["", c.models.map((x) => `- ${modelLabel(x.modelId)}：${usd(x.costMicro)}`).join("\n")] : []),
    "",
    "<sub>API の料金表で換算した金額です。定額プランの実際の請求額とは異なります。</sub>",
  ];
  return lines.join("\n");
}

/** マージされた PR にコメントを1回だけ付ける。権限がないとき（403・404）は failed として残し、やり直さない */
export async function postPrComment(env: Env, projectId: string, prNumber: number, now: string): Promise<"posted" | "skipped" | "failed"> {
  if (!(await prCommentEnabled(env.DB, projectId))) return "skipped";
  const done = await first<{ status: string }>(env.DB, "SELECT status FROM pr_comments WHERE project_id = ? AND pr_number = ?", projectId, prNumber);
  if (done !== null) return "skipped";
  const project = await first<{ full_name: string; installation_id: number }>(env.DB, "SELECT full_name, installation_id FROM projects WHERE id = ? AND removed_at IS NULL", projectId);
  if (project === null) return "skipped";
  const cost = await prCost(env.DB, projectId, prNumber);
  if (cost.sessions === 0) return "skipped"; // AI の作業がない PR には付けない
  try {
    const token = await installationToken(env, project.installation_id);
    const res = await ghFetch(token, `/repos/${project.full_name}/issues/${prNumber}/comments`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: prCommentBody(cost) }),
    });
    const body = (await res.json()) as { id?: number };
    await run(env.DB, "INSERT OR IGNORE INTO pr_comments (project_id, pr_number, status, comment_id, cost_micro, posted_at) VALUES (?, ?, 'posted', ?, ?, ?)", projectId, prNumber, body.id ?? null, cost.costMicro, now);
    return "posted";
  } catch (err) {
    if (err instanceof GitHubError && (err.status === 403 || err.status === 404)) {
      await run(env.DB, "INSERT OR IGNORE INTO pr_comments (project_id, pr_number, status, comment_id, cost_micro, posted_at) VALUES (?, ?, 'failed', NULL, ?, ?)", projectId, prNumber, cost.costMicro, now);
      return "failed";
    }
    throw err;
  }
}
