/**
 * 運営者の画面「プロンプトの推移」のデータ：プロジェクトごとに、日ごと・機能ごとのプロンプト（ターン）の回数。
 * プロンプトの時刻は session_turns、機能は turn_features（毎日の記録で計算し直す。src/estimate/history.ts）から取る。
 * 日付は日本時間で区切る。KV には回数だけを置き、機能の名前は表示のたびに復号する（名前を平文で残さない）
 */
import { all } from "../db.ts";
import { decrypt } from "../lib/crypto.ts";

/** 日ごと・機能ごとの回数（feature_id が NULL は、どの機能にも割り当てられなかったプロンプト） */
export interface PromptDayRow {
  project_id: string;
  project: string;
  feature_id: string | null;
  day: string;
  n: number;
  rework: number;
}

export interface FeatureSeries {
  featureId: string;
  ordinal: number | null;
  name: string | null;
  total: number;
  /** その機能が一度完了したあとのプロンプト（手戻り） */
  rework: number;
  firstDay: string;
  lastDay: string;
  /** days と同じ並びの累計 */
  cumulative: number[];
}

export interface ProjectTimeline {
  projectId: string;
  project: string;
  /** 最初の日から最後の日まで、抜けのない日付（YYYY-MM-DD、日本時間） */
  days: string[];
  daily: { n: number; rework: number }[];
  total: number;
  rework: number;
  unassigned: number;
  /** 回数の多い順 */
  features: FeatureSeries[];
}

export const PROMPT_TIMELINE_CACHE_KEY = "admin:prompt-timeline:v1";
const CACHE_TTL_SECONDS = 3600;

async function loadRows(env: Env): Promise<PromptDayRow[]> {
  const cached = await env.CACHE.get<PromptDayRow[]>(PROMPT_TIMELINE_CACHE_KEY, "json");
  if (cached !== null) return cached;
  const rows = await all<PromptDayRow>(
    env.DB,
    `SELECT tf.project_id, p.full_name AS project, tf.feature_id,
            substr(datetime(st.started_at, '+9 hours'), 1, 10) AS day,
            COUNT(*) AS n, SUM(tf.after_done) AS rework
       FROM turn_features tf
       JOIN session_turns st ON st.session_id = tf.session_id AND st.turn_index = tf.turn_index
       JOIN projects p ON p.id = tf.project_id
      GROUP BY tf.project_id, tf.feature_id, day`,
  );
  await env.CACHE.put(PROMPT_TIMELINE_CACHE_KEY, JSON.stringify(rows), { expirationTtl: CACHE_TTL_SECONDS });
  return rows;
}

/** 毎日の集計をやり直したときに、古い回数を見せないよう消す */
export async function clearPromptTimelineCache(env: Env): Promise<void> {
  await env.CACHE.delete(PROMPT_TIMELINE_CACHE_KEY);
}

function addDay(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
}

/** first から last まで（両端を含む） */
export function dayRange(first: string, last: string): string[] {
  const out: string[] = [];
  for (let d = first; d <= last; d = addDay(d, 1)) out.push(d);
  return out;
}

/** 行を、プロジェクトごとの時系列にまとめる。プロンプトの多いプロジェクトから並べる */
export function buildTimelines(rows: readonly PromptDayRow[], features: ReadonlyMap<string, { ordinal: number | null; name: string | null }>): ProjectTimeline[] {
  const byProject = new Map<string, PromptDayRow[]>();
  for (const r of rows) byProject.set(r.project_id, [...(byProject.get(r.project_id) ?? []), r]);
  const out: ProjectTimeline[] = [];
  for (const [projectId, rs] of byProject) {
    const sortedDays = rs.map((r) => r.day).sort();
    const days = dayRange(sortedDays[0] as string, sortedDays[sortedDays.length - 1] as string);
    const index = new Map(days.map((d, i) => [d, i]));
    const daily = days.map(() => ({ n: 0, rework: 0 }));
    const perFeature = new Map<string, { counts: number[]; rework: number; days: string[] }>();
    let unassigned = 0;
    for (const r of rs) {
      const i = index.get(r.day) as number;
      const cell = daily[i] as { n: number; rework: number };
      cell.n += r.n;
      cell.rework += r.rework;
      if (r.feature_id === null) {
        unassigned += r.n;
        continue;
      }
      const f = perFeature.get(r.feature_id) ?? { counts: days.map(() => 0), rework: 0, days: [] };
      f.counts[i] = (f.counts[i] ?? 0) + r.n;
      f.rework += r.rework;
      f.days.push(r.day);
      perFeature.set(r.feature_id, f);
    }
    const series: FeatureSeries[] = [...perFeature].map(([featureId, f]) => {
      let sum = 0;
      const cumulative = f.counts.map((c) => (sum += c));
      const ds = [...f.days].sort();
      const meta = features.get(featureId);
      return { featureId, ordinal: meta?.ordinal ?? null, name: meta?.name ?? null, total: sum, rework: f.rework, firstDay: ds[0] as string, lastDay: ds[ds.length - 1] as string, cumulative };
    });
    series.sort((a, b) => b.total - a.total || (a.ordinal ?? 0) - (b.ordinal ?? 0));
    out.push({
      projectId,
      project: (rs[0] as PromptDayRow).project,
      days,
      daily,
      total: daily.reduce((s, d) => s + d.n, 0),
      rework: daily.reduce((s, d) => s + d.rework, 0),
      unassigned,
      features: series,
    });
  }
  return out.sort((a, b) => b.total - a.total || a.project.localeCompare(b.project));
}

export async function loadPromptTimelines(env: Env): Promise<ProjectTimeline[]> {
  const rows = await loadRows(env);
  if (rows.length === 0) return [];
  const featureRows = await all<{ id: string; ordinal: number | null; name_enc: string | null }>(
    env.DB,
    "SELECT f.id, f.ordinal, f.name_enc FROM wbs_features f WHERE f.id IN (SELECT DISTINCT feature_id FROM turn_features WHERE feature_id IS NOT NULL)",
  );
  const features = new Map<string, { ordinal: number | null; name: string | null }>();
  for (const f of featureRows) {
    let name: string | null = null;
    if (f.name_enc !== null) {
      try {
        name = await decrypt(env.ENCRYPTION_KEY, f.name_enc);
      } catch {
        name = null;
      }
    }
    features.set(f.id, { ordinal: f.ordinal, name });
  }
  return buildTimelines(rows, features);
}
