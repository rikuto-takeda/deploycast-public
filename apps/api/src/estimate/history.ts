/**
 * 研究用の履歴（2026-10-08）。毎日の記録（recordForecast）のときに残す。
 * - 機能の状態の履歴：前の記録から状態か根拠が変わった機能だけ1行足す（消さない）。
 *   着手日時・完了日時と根拠・完了のあとに作業中へ戻った回数は、ここから出す
 * - プロンプト（ターン）ごとの機能・割り当て方・確からしさ・完了後の手戻りか・種別とその決め方。プロジェクトの分を計算し直して入れ替える
 */
import { all } from "../db.ts";
import type { AggregateInput } from "../domain/aggregate.ts";
import type { DashboardData } from "../domain/dashboard-types.ts";
import { attributeRecorded, turnAttribution } from "./actuals.ts";

export type HistoryState = "todo" | "doing" | "candidate" | "done";

/** 画面の状態を、履歴の状態にする（作業中のうち完了候補を分ける） */
export function historyState(t: Pick<DashboardData["tasks"][number], "state" | "candidate">): HistoryState {
  return t.state === "doing" && t.candidate ? "candidate" : t.state;
}

export async function recordStateEvents(db: D1Database, projectId: string, tasks: DashboardData["tasks"], now: string): Promise<void> {
  const last = await all<{ feature_id: string; state: string; source: string }>(
    db,
    `SELECT e.feature_id, e.state, e.source FROM feature_state_events e
      WHERE e.project_id = ? AND e.id = (SELECT MAX(x.id) FROM feature_state_events x WHERE x.feature_id = e.feature_id)`,
    projectId,
  );
  const prev = new Map(last.map((l) => [l.feature_id, l]));
  const statements = tasks.flatMap((t) => {
    const state = historyState(t);
    const p = prev.get(t.id);
    if (p !== undefined && p.state === state && p.source === t.stateSource) return [];
    return [
      db
        .prepare("INSERT INTO feature_state_events (feature_id, project_id, state, source, at, recorded_at) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(t.id, projectId, state, t.stateSource, t.stateSince ?? now, now),
    ];
  });
  if (statements.length > 0) await db.batch(statements);
}

interface TurnRowLike {
  session_id: string;
  turn_index?: number;
  started_at?: string;
  prompt_check?: string | null;
  intent?: string | null;
}

/** プロンプトの種別と、その決め方 */
export function turnIntent(t: Pick<TurnRowLike, "prompt_check" | "intent">): { intent: string | null; method: string } {
  if (t.intent != null) return { intent: t.intent, method: "jev" };
  switch (t.prompt_check) {
    case "none":
      return { intent: "new", method: "rule" };
    case "not_sent":
      return { intent: null, method: "not_sent" };
    case "keyword":
    case "same_work":
      return { intent: null, method: "pending" };
    default:
      return { intent: null, method: "unknown" };
  }
}

/** 1回の文に入れる行の数（D1 の1文の大きさの上限に収める） */
const CHUNK = 300;

export async function recordTurnFeatures(
  db: D1Database,
  projectId: string,
  input: AggregateInput,
  turns: Parameters<typeof attributeRecorded>[1],
  stats: Parameters<typeof attributeRecorded>[2],
  now: string,
): Promise<void> {
  const firstDone = new Map(
    (
      await all<{ feature_id: string; at: string }>(
        db,
        "SELECT feature_id, MIN(at) AS at FROM feature_state_events WHERE project_id = ? AND state = 'done' GROUP BY feature_id",
        projectId,
      )
    ).map((r) => [r.feature_id, r.at]),
  );
  const work = attributeRecorded(input, turns, stats);
  const rows = turns.flatMap((t) => {
    if (t.turn_index === undefined) return [];
    const a = turnAttribution(work, t);
    const done = a.featureId === null ? undefined : firstDone.get(a.featureId);
    const kind = turnIntent(t);
    return [
      {
        s: t.session_id,
        i: t.turn_index,
        f: a.featureId,
        m: a.method,
        c: a.confidence,
        d: done !== undefined && t.started_at !== undefined && t.started_at > done ? 1 : 0,
        k: kind.intent,
        km: kind.method,
      },
    ];
  });
  const statements = [db.prepare("DELETE FROM turn_features WHERE project_id = ?").bind(projectId)];
  for (let i = 0; i < rows.length; i += CHUNK) {
    statements.push(
      db
        .prepare(
          `INSERT OR REPLACE INTO turn_features (session_id, turn_index, project_id, feature_id, method, confidence, after_done, intent, intent_method, recorded_at)
           SELECT j.value->>'s', j.value->>'i', ?, j.value->>'f', j.value->>'m', j.value->>'c', j.value->>'d', j.value->>'k', j.value->>'km', ? FROM json_each(?) j`,
        )
        .bind(projectId, now, JSON.stringify(rows.slice(i, i + CHUNK))),
    );
  }
  await db.batch(statements);
}
