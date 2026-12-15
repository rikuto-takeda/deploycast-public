/**
 * ダッシュボードのモック用の仮データ。本番の集計と同じ形（DashboardData）を作る。
 * タスクは要件定義書からつくった機能（ADR 0012）。見積もりは画面に出さないので、あといくらは想定の値を置いている。
 */
import { type Baseline, EVM_METHOD_VERSION, futurePv, pvAt, pvStart } from "../domain/evm.ts";
import { jstDay } from "../domain/pace.ts";
import type { DailyPoint, DashboardData, MilestoneRow, ModelRow, TaskRow } from "../domain/dashboard-types.ts";

const $ = (dollars: number) => Math.round(dollars * 1_000_000);
const day = (n: number) => new Date(Date.UTC(2026, 9, 7) - n * 86400_000).toISOString();

type Seed = [number, string, TaskRow["state"], number, number, string[], number | null, number?];

// [順番, 機能, 状態, 金額$, 作業分, モデル, 何日前に終わったか, 失敗セッション]（要件定義書からつくった機能の一覧の想定。ADR 0012）
const seeds: Seed[] = [
  [1, "ユーザー招待メール", "done", 7.4, 110, ["claude-opus-5-5", "claude-haiku-4-5"], 2, 1],
  [2, "パスワード再設定", "done", 1.2, 18, ["claude-sonnet-5-5"], 3],
  [3, "請求先住所の入力チェック", "done", 3.9, 52, ["claude-sonnet-5-5"], 5],
  [4, "ダッシュボードのグラフ", "done", 11.6, 180, ["claude-opus-5-5"], 6, 2],
  [5, "API のレート制限", "done", 5.3, 70, ["claude-opus-5-5"], 9],
  [6, "組織の削除", "done", 6.1, 88, ["claude-sonnet-5-5", "claude-opus-5-5"], 12],
  [7, "請求書のPDF出力", "doing", 6.8, 95, ["claude-opus-5-5"], null],
  [8, "管理画面の検索", "doing", 2.1, 30, ["claude-sonnet-5-5"], null],
  [9, "ログイン後のリダイレクト先を保持", "doing", 0.9, 12, ["claude-sonnet-5-5"], null],
  [10, "Stripe の Webhook 再送", "todo", 0, 0, [], null],
  [11, "CSV インポート", "todo", 0, 0, [], null],
];

/** 機能の説明（見本） */
const DESCRIPTIONS: Record<number, string> = {
  1: "招待したメンバーに、参加用のリンクをメールで送る",
  2: "メールのリンクから、パスワードを設定し直す",
  3: "請求先の住所と郵便番号の形式を確かめる",
  4: "利用の推移を、日ごとのグラフで見せる",
  5: "1分あたりの API の呼び出し回数を制限する",
  6: "組織と、組織のデータをまとめて消す",
  7: "請求書を PDF にして、ダウンロードできるようにする",
  8: "メンバー・組織を名前とメールで探す",
  9: "ログインの前に開いていた画面に戻す",
  10: "届かなかった Webhook を、時間をおいて送り直す",
  11: "CSV から、メンバーをまとめて登録する",
};

export function mockDashboard(variant: "normal" | "early" = "normal"): DashboardData {
  const tasks: TaskRow[] = seeds
    .filter((s) => variant === "normal" || s[2] !== "done")
    .map(([number, title, state, cost, minutes, models, closedDaysAgo, failed]) => ({
      kind: "feature",
      id: `f${number}`,
      number,
      title,
      description: DESCRIPTIONS[number] ?? null,
      lastActivityAt: closedDaysAgo !== null ? day(closedDaysAgo) : cost === 0 ? null : day(number - 7),
      url: null,
      state,
      stateSource: state === "done" && number === 3 ? "auto" : "activity",
      costMicro: $(cost),
      unknownCostSessions: 0,
      activeSeconds: minutes * 60,
      sessions: cost === 0 ? 0 : Math.max(1, Math.round(minutes / 40)),
      failedSessions: failed ?? 0,
      models,
      closedAt: closedDaysAgo === null ? null : day(closedDaysAgo),
      // 見本では「請求書のPDF出力」を完了候補にする
      candidate: number === 7,
      stateSince: closedDaysAgo === null ? null : day(closedDaysAgo),
    }));

  const milestones: MilestoneRow[] = [{ number: 1, title: "請求まわりの改善", dueOn: day(-14), url: "https://github.com/acme/web-app/milestone/1" }];

  const done = tasks.filter((t) => t.state === "done");
  const open = tasks.filter((t) => t.state !== "done");
  const unlinked = { sessions: 4, costMicro: $(3.1) };
  const spentMicro = tasks.reduce((a, t) => a + t.costMicro, 0) + unlinked.costMicro;

  // 見積もり（画面には出さない）を、完了した機能の実績で補正した残りの金額の想定
  const remainingMicro = variant === "normal" ? $(38.5) : null;
  // あと何日（ADR 0023）：これまでのペースから。10月7日から、平日に作業して約14日後
  const days = variant === "normal" ? { calendarDays: 14, workDays: 9.4, finishOn: "2026-10-21", basis: "pace" as const, assumedDaily: false } : null;

  const models: ModelRow[] = [
    { modelId: "claude-opus-5-5", costMicro: $(31.2), outputTokens: 1_480_000, tasks: 4, avgCostPerDoneTaskMicro: $(8.1), acceptanceRate: null, finishedTasks: 0 },
    { modelId: "claude-sonnet-5-5", costMicro: $(17.1), outputTokens: 2_210_000, tasks: 5, avgCostPerDoneTaskMicro: $(3.7), acceptanceRate: null, finishedTasks: 0 },
    { modelId: "claude-haiku-4-5", costMicro: $(1.7), outputTokens: 640_000, tasks: 0, avgCostPerDoneTaskMicro: null, acceptanceRate: null, finishedTasks: 0 },
  ];

  // 予定・出来高・実コストの想定（ADR 0024）：20日前に計画を固定し、10月25日までに配った
  const H = 3600;
  const bac = $(70);
  const bacHuman = 40 * H;
  const evNow = $(40);
  const evHumanNow = 22 * H;
  const acHumanNow = 26 * H;
  // 作業を始めた日（推移の最初の日）から、完了予定日まで
  const BASE_AGO = 29;
  const FINISH_IN = 18;
  // 本物と同じ計算で、作業を始めた日（推移の最初の日）の 0 から完了予定日の BAC までの直線を引く
  const base: Baseline = {
    id: 1,
    createdAt: day(BASE_AGO),
    reason: "initial",
    wbsVersionId: null,
    startOn: day(BASE_AGO).slice(0, 10),
    finishOn: day(-FINISH_IN).slice(0, 10),
    finishSource: "forecast",
    deadlineOn: null,
    estimateBasis: null,
    methodVersion: EVM_METHOD_VERSION,
    bacAiMicro: bac,
    bacHumanSeconds: bacHuman,
    evAiStartMicro: 0,
    evHumanStartSeconds: 0,
    weekdayP: [1, 1, 1, 1, 1, 1, 1],
    budgets: new Map(),
  };
  const pvAi = (n: number) => pvAt(base, Date.parse(day(n)))?.aiMicro ?? null;
  const pvHuman = (n: number) => pvAt(base, Date.parse(day(n)))?.humanSeconds ?? null;

  // 推移：30日分
  const daily: DailyPoint[] = [];
  for (let n = 29; n >= 0; n--) {
    const date = day(n);
    const progressRatio = (30 - n) / 30;
    daily.push({
      date,
      spentMicro: Math.round(spentMicro * Math.pow(progressRatio, 1.15)),
      done: done.filter((t) => t.closedAt !== null && Date.parse(t.closedAt) <= Date.parse(date)).length,
      total: open.length + done.length,
      evMicro: variant === "normal" ? Math.round(evNow * Math.pow(progressRatio, 1.3)) : null,
      evHumanSeconds: variant === "normal" ? Math.round(evHumanNow * Math.pow(progressRatio, 1.3)) : null,
      humanSeconds: Math.round(acHumanNow * progressRatio),
      pvMicro: variant === "normal" ? pvAi(n) : null,
      pvHumanSeconds: variant === "normal" ? pvHuman(n) : null,
    });
  }

  return {
    project: { id: "mock", fullName: "acme/web-app" },
    asOf: day(0),
    plan: "ready",
    spentMicro,
    remainingTokens: null,
    remaining:
      remainingMicro === null
        ? { kind: "insufficient", reason: "Claude Code か Codex で作業すると計算できます" }
        : { kind: "ok", value: { micro: remainingMicro, basis: "actuals" } },
    totalAtCompletion:
      remainingMicro === null ? { kind: "insufficient", reason: "Claude Code か Codex で作業すると計算できます" } : { kind: "ok", value: spentMicro + remainingMicro },
    daysLeft: days === null ? { kind: "insufficient", reason: "Claude Code か Codex で作業すると計算できます" } : { kind: "ok", value: days },
    deadline:
      variant === "normal"
        ? { dueOn: "2026-10-31", source: "user", outlook: "on_track", slackDays: 10, lateDays: null, neededDaysPerWeek: null }
        : null,
    evm:
      variant === "normal"
        ? {
            bacMicro: bac,
            bacHumanSeconds: bacHuman,
            evMicro: evNow,
            evHumanSeconds: evHumanNow,
            acHumanSeconds: acHumanNow,
            adoptedAt: day(29),
            evBeforeMicro: 0,
            evBeforeHumanSeconds: 0,
            start: { on: day(BASE_AGO).slice(0, 10) },
            estimate: { bacMicro: bac, bacHumanSeconds: bacHuman, features: [] },
            pvStart: (({ at, aiMicro, humanSeconds }) => ({ at, pvMicro: aiMicro, pvHumanSeconds: humanSeconds }))(pvStart(base)),
            pvMicro: pvAi(0),
            pvHumanSeconds: pvHuman(0),
            pvFuture: futurePv(base, jstDay(day(0))).map((p) => ({ date: p.date, pvMicro: p.aiMicro, pvHumanSeconds: p.humanSeconds })),
            baseline: { createdAt: day(BASE_AGO), startOn: day(BASE_AGO).slice(0, 10), finishOn: day(-FINISH_IN).slice(0, 10), finishSource: "forecast", reason: "initial" },
          }
        : null,
    pace:
      variant === "normal"
        ? {
            basis: "pace",
            remainingWorkDays: 9.4,
            remainingWorkHours: 28.2,
            workFrequency: 0.68,
            weekdays: [0.1, 0.9, 0.9, 0.85, 0.9, 0.8, 0.15].map((p) => ({ p, hours: 3 })),
            hoursPerWorkday: 3,
            learned: true,
            source: "project",
            fpPerWorkday: 4.1,
            promptRates: null,
            doneFp: 82,
            openFp: 38.5,
            workedDays: 20,
            startDate: day(29).slice(0, 10),
            daysLeftSpend: 11.3,
          }
        : null,
    progress: { done: done.length, open: open.length, excluded: 0 },
    unlinked,
    unknownCostSessions: variant === "normal" ? 1 : 0,
    unreadUsageSessions: variant === "normal" ? 1 : 0,
    tasks,
    milestones,
    daily: variant === "normal" ? daily : daily.map((p) => ({ ...p, done: 0 })),
    projectedFinish: days === null ? null : `${days.finishOn}T14:59:59.000Z`,
    models: variant === "normal" ? models : models.slice(1, 2).map((m) => ({ ...m, avgCostPerDoneTaskMicro: null })),
  };
}
