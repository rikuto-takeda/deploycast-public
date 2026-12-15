/**
 * 予定・出来高・実コスト（PV・EV・AC。ADR 0024）。
 *
 * - EV（出来高）：ベースラインに固定した機能ごとの予算額 × 進み具合（0/50/100：未着手 0、作業中 50%、完了 100%）。
 *   PV と同じ予算額で数えないと、見積もりが変わったときに PV と EV を比べられなくなる
 * - PV（計画値）：開発を始めた日（最初のプロンプトかコミットの日）を 0 とし、
 *   予定の完了日（納期があれば納期）に BAC（その時点の見積もりの合計）になる直線。計画（ベースライン）は作った日に固定する。
 *   毎日の予測をそのまま使うと、予定と実績がいつも一致して遅れが見えないため
 * - ベースラインは、最初に出せた日と、要件定義書（WBS）の版・納期・見積もりの出どころが変わったときに作り直す（前のものは消さない）。
 *   見積もりの出どころ（仮の値 → 実績など）が変わると BAC の桁が変わり、固定した PV と今の EV を比べられなくなるため
 * - 2種類：AI の料金（マイクロドル）と、人の時間（アクティブ時間。秒）。人の時間は、時給があれば画面で金額にする
 */
import { all, first, run } from "../db.ts";
import type { PromptRates } from "../estimate/prompt-model.ts";
import type { DashboardData } from "./dashboard-types.ts";
import { daysBetween, jstDay } from "./pace.ts";

/** PV の配り方・EV の数え方の版。変えたら上げる */
export const EVM_METHOD_VERSION = "2026-10-13.3"; // PV を開発を始めた日の 0 からの直線に。EV を固定した機能ごとの予算額で数える
/** 作業中の機能を、見積もりの何割として数えるか（0/50/100） */
export const DOING_CREDIT = 0.5;
/** 予定の線を先まで描く上限（日） */
const MAX_PV_DAYS = 730;

export interface Baseline {
  id: number;
  createdAt: string;
  /**
   * initial：最初 ／ wbs：要件定義書の版が変わった ／ deadline：納期が変わった ／ estimate：見積もりの出どころが変わった ／
   * method：PV の引き方を変えた ／ start：作業を始めた日が前にずれた（前の記録が届いた）
   */
  reason: "initial" | "wbs" | "deadline" | "estimate" | "method" | "start";
  methodVersion: string;
  /** 見積もりの出どころ（estimateBasis）。古い行は null */
  estimateBasis: string | null;
  wbsVersionId: string | null;
  /** 開発を始めた日（日本時間）。PV の出発点（0） */
  startOn: string;
  /** 予定の完了日 */
  finishOn: string;
  /** deadline：納期まで ／ forecast：その日の完了予定日まで */
  finishSource: "deadline" | "forecast";
  deadlineOn: string | null;
  bacAiMicro: number | null;
  bacHumanSeconds: number | null;
  evAiStartMicro: number;
  evHumanStartSeconds: number;
  /** 曜日ごと（0：日曜）の作業する確率。研究用に残す（PV の引き方には使わない） */
  weekdayP: number[];
  /** 機能ごとの予算額（固定）。EV はこれ × 進み具合。ベースラインのあとで増えた機能は 0 として数える */
  budgets: Map<string, { aiMicro: number | null; humanSeconds: number | null }>;
}

/** 機能の進み具合（0/50/100）。at の時点で完了していれば 1、着手していれば 0.5 */
export function creditAt(f: { startedAt: string | null; doneAt: string | null; state: "todo" | "doing" | "done" }, at: number): number {
  if (f.doneAt !== null && Date.parse(f.doneAt) <= at) return 1;
  if (f.state !== "todo" && f.startedAt !== null && Date.parse(f.startedAt) <= at) return DOING_CREDIT;
  return 0;
}

const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** 作業を始めた日の始め（日本時間 0時）と、予定の完了日の終わり（日本時間 24時） */
export const planStartMs = (b: Pick<Baseline, "startOn">) => Date.parse(`${b.startOn}T00:00:00+09:00`);
export const planFinishMs = (b: Pick<Baseline, "finishOn">) => Date.parse(`${b.finishOn}T00:00:00+09:00`) + 86_400_000;

/**
 * 時刻 at までに、予定の何割が終わっているはずか。作業を始めた日の始めから予定の完了日の終わりまでの、時間に比例する直線。
 * グラフの点の時刻と値がずれないよう、日ではなく時刻で数える。作業を始める前は null
 */
export function plannedFraction(b: Pick<Baseline, "startOn" | "finishOn">, at: number): number | null {
  const start = planStartMs(b);
  const finish = planFinishMs(b);
  if (at < start) return null;
  if (at >= finish) return 1;
  return (at - start) / (finish - start);
}

/** 時刻 at の PV（AI の料金・人の時間）。作業を始める前は null */
export function pvAt(b: Baseline, at: number): { aiMicro: number | null; humanSeconds: number | null } | null {
  const f = plannedFraction(b, at);
  if (f === null) return null;
  const v = (bac: number | null, start: number) => (bac === null ? null : Math.round(start + (bac - start) * f));
  return { aiMicro: v(b.bacAiMicro, b.evAiStartMicro), humanSeconds: v(b.bacHumanSeconds, b.evHumanStartSeconds) };
}

/** 予定の線の出発点（作業を始めた日の始め）と、その値 */
export function pvStart(b: Baseline): { at: string; aiMicro: number | null; humanSeconds: number | null } {
  return { at: new Date(planStartMs(b)).toISOString(), aiMicro: b.bacAiMicro === null ? null : b.evAiStartMicro, humanSeconds: b.bacHumanSeconds === null ? null : b.evHumanStartSeconds };
}

/** 明日から予定の完了日までの PV（グラフの先の部分）。各日の終わり（日本時間 24時）の値 */
export function futurePv(b: Baseline, today: string): { date: string; aiMicro: number | null; humanSeconds: number | null }[] {
  const out: { date: string; aiMicro: number | null; humanSeconds: number | null }[] = [];
  for (let n = 1; n <= MAX_PV_DAYS; n++) {
    const d = addDays(today, n);
    if (d > b.finishOn) break;
    const pv = pvAt(b, Date.parse(`${d}T00:00:00+09:00`) + 86_400_000 - 1);
    if (pv !== null) out.push({ date: d, ...pv });
  }
  return out;
}

/**
 * 見積もりの出どころ。区分ごとの X回（仮の値か実績か）と、1回あたりの AI の料金・監督時間がどこの実績か。
 * 実績の平均が少し動くだけでは変わらず、仮の値から実績に変わったときなど、見積もりの桁が変わるときだけ変わる
 */
export function estimateBasis(r: PromptRates | null): string | null {
  if (r === null) return null;
  return `X:A=${r.prompts.A.source},B=${r.prompts.B.source},C=${r.prompts.C.source};cost=${r.costSource ?? "ai"};supervise=${r.superviseSource}`;
}

// 出どころの確かさ：仮の値・AI の見積もり ＜ 全体の実績 ＜ このプロジェクトの実績（X回は 仮の値 ＜ 実績）
const BASIS_RANK: Record<string, number> = { prior: 0, ai: 0, all: 1, actual: 1, project: 2 };

/**
 * 見積もりの出どころが確かになったか。どれも前より悪くならず、1つ以上よくなったときだけ true。
 * 記録が一時的に欠けて実績から仮の値に戻ったときに、計画を古い見積もりで引き直さないため
 */
export function basisImproved(prev: string, next: string): boolean {
  const parse = (b: string) => new Map(b.split(/[;,]/).map((kv) => kv.replace(/^X:/, "").split("=") as [string, string]));
  const a = parse(prev);
  const n = parse(next);
  let better = false;
  for (const [k, v] of n) {
    const before = BASIS_RANK[a.get(k) ?? ""] ?? 0;
    const after = BASIS_RANK[v] ?? 0;
    if (after < before) return false;
    if (after > before) better = true;
  }
  return better;
}

/** 新しいベースラインが要るか。要るならその理由 */
export function baselineReason(
  latest: Baseline | null,
  current: { wbsVersionId: string | null; deadlineOn: string | null; estimateBasis: string | null; startOn?: string | null },
): Baseline["reason"] | null {
  if (latest === null) return "initial";
  if (latest.wbsVersionId !== current.wbsVersionId) return "wbs";
  if (latest.deadlineOn !== current.deadlineOn) return "deadline";
  if (current.estimateBasis !== null && (latest.estimateBasis === null || basisImproved(latest.estimateBasis, current.estimateBasis))) return "estimate";
  if (latest.methodVersion !== EVM_METHOD_VERSION) return "method";
  // コミットの取り込みや、途切れていた記録の引き継ぎで、作業を始めた日が前にずれたら、そこから引き直す
  if (current.startOn != null && current.startOn < latest.startOn) return "start";
  return null;
}

// D1 ---------------------------------------------------------------------------

interface BaselineRow {
  id: number;
  created_at: string;
  reason: string;
  wbs_version_id: string | null;
  start_on: string;
  finish_on: string;
  finish_source: string;
  deadline_on: string | null;
  bac_ai_micro: number | null;
  bac_human_seconds: number | null;
  ev_ai_start_micro: number;
  ev_human_start_seconds: number;
  weekday_p: string;
  estimate_basis: string | null;
  method_version: string;
}

function toBaseline(r: BaselineRow, budgets: Baseline["budgets"] = new Map()): Baseline {
  let weekdayP: number[] = [1, 1, 1, 1, 1, 1, 1];
  try {
    const v = JSON.parse(r.weekday_p) as unknown;
    if (Array.isArray(v) && v.length === 7 && v.every((x) => typeof x === "number")) weekdayP = v as number[];
  } catch {
    // 読めなければ毎日にする
  }
  return {
    id: r.id,
    createdAt: r.created_at,
    reason: r.reason === "wbs" || r.reason === "deadline" || r.reason === "estimate" || r.reason === "method" || r.reason === "start" ? r.reason : "initial",
    methodVersion: r.method_version,
    estimateBasis: r.estimate_basis,
    wbsVersionId: r.wbs_version_id,
    startOn: r.start_on,
    finishOn: r.finish_on,
    finishSource: r.finish_source === "deadline" ? "deadline" : "forecast",
    deadlineOn: r.deadline_on,
    bacAiMicro: r.bac_ai_micro,
    bacHumanSeconds: r.bac_human_seconds,
    evAiStartMicro: r.ev_ai_start_micro,
    evHumanStartSeconds: r.ev_human_start_seconds,
    weekdayP,
    budgets,
  };
}

export async function latestBaseline(db: D1Database, projectId: string): Promise<Baseline | null> {
  const r = await first<BaselineRow>(db, "SELECT * FROM evm_baselines WHERE project_id = ? ORDER BY id DESC LIMIT 1", projectId);
  if (r === null) return null;
  const rows = await all<{ feature_id: string; budget_ai_micro: number | null; budget_human_seconds: number | null }>(
    db,
    "SELECT feature_id, budget_ai_micro, budget_human_seconds FROM evm_baseline_features WHERE baseline_id = ?",
    r.id,
  );
  return toBaseline(r, new Map(rows.map((x) => [x.feature_id, { aiMicro: x.budget_ai_micro, humanSeconds: x.budget_human_seconds }])));
}

export async function baselineHistory(db: D1Database, projectId: string): Promise<Baseline[]> {
  return (await all<BaselineRow>(db, "SELECT * FROM evm_baselines WHERE project_id = ? ORDER BY id", projectId)).map((r) => toBaseline(r));
}

/**
 * 必要ならベースラインを作る（毎日の予測と、納期を入れたとき）。作ったら true。
 * 見積もりの合計（BAC）と、予定の完了日（納期、なければ完了予定日）が出せないときは作らない
 */
export async function ensureBaseline(db: D1Database, d: DashboardData, wbsVersionId: string | null, now: string): Promise<boolean> {
  const est = d.evm?.estimate ?? null;
  if (d.plan !== "ready" || d.evm === null || est === null || est.bacMicro === null) return false;
  const today = jstDay(now);
  const deadlineOn = d.deadline?.dueOn ?? null;
  const basis = estimateBasis(d.pace?.promptRates ?? null);
  const reason = baselineReason(await latestBaseline(db, d.project.id), { wbsVersionId, deadlineOn, estimateBasis: basis, startOn: d.evm.start?.on ?? null });
  if (reason === null) return false;
  const forecastOn = d.daysLeft.kind === "ok" ? d.daysLeft.value.finishOn : null;
  const useDeadline = deadlineOn !== null && daysBetween(today, deadlineOn) > 0;
  const finishOn = useDeadline ? deadlineOn : forecastOn;
  if (finishOn === null) return false;
  // 出発点：開発を始めた日（なければ今日）に 0
  const startOn = d.evm.start !== null && d.evm.start.on <= today ? d.evm.start.on : today;
  const row = await first<{ id: number }>(
    db,
    `INSERT INTO evm_baselines (project_id, created_at, reason, wbs_version_id, start_on, finish_on, finish_source, deadline_on,
       bac_ai_micro, bac_human_seconds, ev_ai_start_micro, ev_human_start_seconds, weekday_p, method_version, estimate_basis)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    d.project.id,
    now,
    reason,
    wbsVersionId,
    startOn,
    finishOn,
    useDeadline ? "deadline" : "forecast",
    deadlineOn,
    est.bacMicro,
    est.bacHumanSeconds,
    0,
    0,
    JSON.stringify((d.pace?.weekdays ?? []).length === 7 ? (d.pace?.weekdays ?? []).map((w) => Math.round(w.p * 1000) / 1000) : [1, 1, 1, 1, 1, 1, 1]),
    EVM_METHOD_VERSION,
    basis,
  );
  if (row === null) return false;
  // 機能ごとの予算額を固定する（EV はこれで数える）
  const stmt = db.prepare("INSERT INTO evm_baseline_features (baseline_id, feature_id, budget_ai_micro, budget_human_seconds) VALUES (?, ?, ?, ?)");
  if (est.features.length > 0) await db.batch(est.features.map((f) => stmt.bind(row.id, f.id, f.aiMicro, f.humanSeconds)));
  return true;
}
