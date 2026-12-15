import type { PromptRates } from "../estimate/prompt-model.ts";
/**
 * ダッシュボードに渡すデータの形。モック（仮のデータ）と本番の集計が、同じ形を作る。
 * 金額はマイクロドルの整数、時間は秒。表示用の整形は views 側で行う。
 */

export type Estimate<T> = { kind: "ok"; value: T } | { kind: "insufficient"; reason: string };

/** 機能の状態（ADR 0012 §3） */
export type FeatureState = "todo" | "doing" | "done";

/** タスク ＝ WBS の機能（ADR 0012） */
export interface TaskRow {
  kind: "feature";
  id: string;
  /** 機能の並び順（1から） */
  number: number;
  /** 機能の名前（復号したもの） */
  title: string;
  /** 機能の説明（復号したもの）。なければ null */
  description: string | null;
  /** 最後に動いた時刻（作業・コミット・手で直した時刻のいちばん新しいもの）。なければ null */
  lastActivityAt: string | null;
  url: string | null;
  state: FeatureState;
  /** 状態をどう決めたか：ユーザーが直した ／ 対応づいた Issue ／ 自動の推定 ／ 作業の有無 */
  stateSource: "user" | "issue" | "agent" | "auto" | "activity";
  /** コストが読み取れたセッションの合計。紐付いたセッションがなければ 0 */
  costMicro: number;
  /** コストを読み取れなかったセッションの数 */
  unknownCostSessions: number;
  activeSeconds: number;
  sessions: number;
  failedSessions: number;
  /** 出力トークンが多い順 */
  models: string[];
  /** 完了した時刻 */
  closedAt: string | null;
  /**
   * 完了候補：作業中のうち、完了らしいがまだ確定していないもの（エージェントが完了を申告し push 待ち、または仕上げらしいコミットがあり7日たっていない）。
   * 確認は任意で、タスクボードの「完了にする」で確定できる。押さなくても自動で確定する
   */
  candidate: boolean;
  /** 今の状態になった時刻の目安（研究用の状態の履歴に使う）。未着手なら null */
  stateSince: string | null;
}

export interface MilestoneRow {
  number: number;
  /** 表示するときに GitHub から取得する。取れなければ null */
  title: string | null;
  dueOn: string | null;
  url: string;
}

/** 日ごとの累計（コストと進み具合の推移） */
export interface DailyPoint {
  /** その日の終わり（UTC） */
  date: string;
  /** その日までに使った金額の累計 */
  spentMicro: number;
  /** その日までに終わった機能の累計 */
  done: number;
  /** 機能の総数 */
  total: number;
  /** EVM（ADR 0024）。EV：その日までの出来高（見積もり × 0/50/100）。人の時間は秒（アクティブ時間） */
  evMicro?: number | null;
  evHumanSeconds?: number | null;
  /** AC の人の時間：その日までのアクティブ時間の累計 */
  humanSeconds?: number;
  /** PV：その日の計画値。ベースラインがない・基準の日より前は null */
  pvMicro?: number | null;
  pvHumanSeconds?: number | null;
}

/** 予定・出来高・実コスト（ADR 0024）。AI の料金はマイクロドル、人の時間は秒 */
export interface EvmSummary {
  /** BAC：全体の予算額。ベースラインがあればその固定した値、なければ今の見積もり。出せなければ null */
  bacMicro: number | null;
  bacHumanSeconds: number | null;
  /** 今の EV（ベースラインの機能ごとの予算額 × 0/50/100。ベースラインがなければ今の見積もりで数える） */
  evMicro: number;
  evHumanSeconds: number;
  /** DeployCast を使い始めた時刻（最初のセッション）。まだなければ null */
  adoptedAt: string | null;
  /**
   * 使い始める前に終わっていた分の EV。その分の AC（使った金額）はわからないので、CPI ＝（EV − これ）÷ AC で出す。
   * グラフの EV には含める
   */
  evBeforeMicro: number;
  evBeforeHumanSeconds: number;
  /** 今の AC（人の時間） */
  acHumanSeconds: number;
  /** 開発を始めた日（日本時間。最初のプロンプトかコミットの日）。PV の出発点（0）。作業日がなければ null */
  start: { on: string } | null;
  /** 今日の PV（ベースラインがなければ null） */
  pvMicro: number | null;
  pvHumanSeconds: number | null;
  /**
   * 今の見積もり（ベースラインを作り直すときに固定する値）。画面には出さない。
   * BAC と機能ごとの予算額を、今の見積もりで数えたもの
   */
  estimate: {
    bacMicro: number | null;
    bacHumanSeconds: number | null;
    features: { id: string; aiMicro: number | null; humanSeconds: number | null }[];
  };
  /** 予定の線の出発点（作業を始めた日の始め。日本時間 0時）。ベースラインがなければ null */
  pvStart: { at: string; pvMicro: number | null; pvHumanSeconds: number | null } | null;
  /** 予定の線の先（明日から予定の完了日まで） */
  pvFuture: { date: string; pvMicro: number | null; pvHumanSeconds: number | null }[];
  baseline: { createdAt: string; startOn: string; finishOn: string; finishSource: "deadline" | "forecast"; reason: "initial" | "wbs" | "deadline" | "estimate" | "method" | "start" } | null;
}

export interface ModelRow {
  modelId: string;
  costMicro: number;
  outputTokens: number;
  /** このモデルを主に使ったタスクの数 */
  tasks: number;
  /** このモデルを主に使った、完了した機能の平均コスト */
  avgCostPerDoneTaskMicro: number | null;
  /** 受け入れ率（機能単位では、まだ出さない。null） */
  acceptanceRate: number | null;
  finishedTasks: number;
}

export interface DashboardData {
  project: { id: string; fullName: string };
  asOf: string;

  /** WBS の状態。none：要件定義書が見つからない ／ pending：まだ作っていない ／ ready：機能がある */
  plan: "none" | "pending" | "ready";
  /** ここまでいくら */
  spentMicro: number;
  /** あといくら。basis：estimate は見積もりのまま、actuals は完了した機能の実績で補正済み */
  remaining: Estimate<{ micro: number; basis: "estimate" | "actuals" }>;
  /** あといくらのもとになったトークン数（残りの機能の見積もり ÷ CPI）。モデル別の比較予測に使う。出せなければ null */
  remainingTokens: { in: number; out: number } | null;
  /** 終わるまでの合計（ここまで＋あと） */
  totalAtCompletion: Estimate<number>;
  /**
   * あと何日（ADR 0023）。calendarDays：完了予定日までの日数 ／ workDays：残りの作業日数 ／ finishOn：完了予定日（日本時間の日付）／
   * basis：size（機能の大きさから）・bottomup（ボトムアップの見積もりから）・pace（これまでのペースから）／
   * assumedDaily：記録が少なく、毎日2時間作業する前提で出した
   */
  daysLeft: Estimate<{ calendarDays: number; workDays: number; finishOn: string; basis: "size" | "bottomup" | "pace"; assumedDaily: boolean }>;
  /**
   * 納期との比較（納期がなければ null）。source：user（入力された納期）・milestone（Milestone の期日）。
   * slackDays：間に合うときの余裕 ／ lateDays：遅れる日数 ／ neededDaysPerWeek：間に合わせるのに要る週あたりの作業日数（毎日でも足りなければ null）
   */
  deadline: {
    dueOn: string;
    source: "user" | "milestone";
    outlook: "on_track" | "behind" | "unknown";
    slackDays: number | null;
    lateDays: number | null;
    neededDaysPerWeek: number | null;
  } | null;
  /** あと何日の計算に使った値（研究用に毎日保存する。画面には出さない） */
  pace: PaceRecord | null;
  /** 予定・出来高・実コスト（ADR 0024）。機能の一覧がなければ null */
  evm: EvmSummary | null;

  progress: { done: number; open: number; excluded: number };

  /** どの機能にも当てはまらない作業（一覧にない作業） */
  unlinked: { sessions: number; costMicro: number };
  /** コストを読み取れなかったセッション（合計には入れていない） */
  unknownCostSessions: number;
  /** そのうち、会話の記録を読めなかったセッション（使用量そのものが分からない） */
  unreadUsageSessions: number;

  tasks: TaskRow[];
  milestones: MilestoneRow[];
  models: ModelRow[];

  /** 推移（古い順） */
  daily: DailyPoint[];
  /** 今のペースで全タスクが終わる見込みの日（出せなければ null） */
  projectedFinish: string | null;
}

/** あと何日の計算に使った値（forecasts に保存する。ADR 0023） */
export interface PaceRecord {
  basis: "size" | "bottomup" | "pace" | null;
  remainingWorkDays: number | null;
  remainingWorkHours: number | null;
  workFrequency: number | null;
  weekdays: { p: number; hours: number }[];
  hoursPerWorkday: number;
  learned: boolean;
  /** どの記録から学んだか（ADR 0027）。project：このリポジトリ ／ accounts：作業した人のすべてのリポジトリ ／ assumed：毎日2時間の前提 */
  source: "project" | "accounts" | "assumed";
  fpPerWorkday: number | null;
  /** プロンプト回数で見積もるのに使った値（ADR 0025） */
  promptRates: PromptRates | null;
  doneFp: number;
  openFp: number;
  workedDays: number;
  startDate: string | null;
  /** 前の式（あといくら ÷ 直近14日の1日あたりの利用額）。比べるために残す */
  daysLeftSpend: number | null;
}
