/**
 * ダッシュボードの数字を計算する（要件定義書 §4.2、ADR 0012）。
 * DB から読んだ行を受け取り、DashboardData を返す純粋な関数。DB や GitHub には触れない。
 *
 * - タスク：要件定義書から作った WBS の機能。WBS がなければ「ここまでいくら」だけを出す
 * - セッションの割り当て：プロンプトごとに、エージェントの申告 → そのあとのコミットの機能 → セッションの機能（attribution.ts。ADR 0019・0030）。
 *   どれでもなければ「一覧にない作業」
 * - 機能の状態：ユーザーが直した状態 → 対応づいた Issue がすべて完了 → エージェントの完了の申告（その機能のコミットが push されたら確定。ADR 0019）
 *   → 最後の作業から7日たち、仕上げらしいコミットがある → 作業の有無
 * - あといくら・あと何日：EVM の考え方（BAC・EV・CPI・EAC）。見積もりはボトムアップの見積もり（トークン）を、
 *   このプロジェクトで一番使っているモデルの単価で金額にしたもの。AC（実際の金額）は、これまでに使ったトークンに API の単価を
 *   かけた金額の全部（どの機能か分からない作業も含める）。あといくら ＝（BAC − EV）÷ CPI、CPI ＝ EV ÷ AC。機能ごとの見積もり額は画面に出さない
 */
import { findPrice } from "@deploycast/shared";
import type { DailyPoint, DashboardData, Estimate, FeatureState, ModelRow, TaskRow } from "./dashboard-types.ts";
import { type Baseline, creditAt, futurePv, pvAt, pvStart } from "./evm.ts";
import { combinePaces, compareDeadline, jstDay, learnPace, projectFinish, remainingWork, type WorkDay } from "./pace.ts";
import { estimateFeature, type PromptRates } from "../estimate/prompt-model.ts";
import { attributeWork, type TurnInput } from "./attribution.ts";

export const PACE_WINDOW_DAYS = 14;
/** 前の式のあと何日（研究データにだけ残す）を出すのに要る、直近14日の作業日数 */
export const PACE_MIN_ACTIVE_DAYS = 3;
/** 自動で完了にする：最後の作業からの日数と、仕上げらしさの確率 */
export const AUTO_DONE_QUIET_DAYS = 7;
export const AUTO_DONE_FINISHING = 0.6;
/** CPI を収める範囲 */
const CPI_MIN = 0.2;
const CPI_MAX = 5;
const DAILY_DAYS = 30;
/** 予定（PV）の線があるとき、作業を始めた日までさかのぼって出す日数の上限 */
const DAILY_MAX_DAYS = 180;
const DAY_MS = 86_400_000;

export interface FeatureInput {
  id: string;
  ordinal: number;
  /** 復号した名前 */
  name: string;
  /** 復号した説明。なければ null。古いテストでは省略 */
  description?: string | null;
  /** ボトムアップの見積もり（トークン）。なければ見積もりに入れない */
  estTokensIn: number | null;
  estTokensOut: number | null;
  userState: "done" | "doing" | null;
  userStateAt: string | null;
  /** エージェントが MCP の complete_task で完了を申告した最後の時刻（§4.5）。なければ null。古いテストでは省略 */
  agentDoneAt?: string | null;
  /** FP（未調整）と、ボトムアップの見積もり（分）。あと何日に使う（ADR 0023）。古いテストでは省略 */
  fp?: number | null;
  bottomupMinutes?: number | null;
}

export interface SessionInput {
  id: string;
  startedAt: string;
  costMicro: number | null;
  /** 会話の記録を読めず、使用量が分からない（parse_failed）。古いテストでは省略 */
  usageUnread?: boolean;
  activeSeconds: number;
  failed: boolean;
  branch: string | null;
  /** session_links の Issue・PR（なければ null） */
  issueNumber: number | null;
  prNumber: number | null;
}

export interface UsageInput {
  sessionId: string;
  modelId: string;
  outputTokens: number;
  costMicro: number | null;
}

export interface CommitLinkInput {
  sha: string;
  featureId: string | null;
  finishing: number | null;
  committedAt: string | null;
  /** 対応づけの確からしさ（0〜1）。古いテストでは省略 */
  confidence?: number | null;
  /** 機能ごとの実質の行数（ファイルごとの判定。ADR 0030 §2）。featureId が null は共通の土台など。なければ featureId だけ */
  lines?: { featureId: string | null; lines: number }[];
}

export interface IssueInput {
  number: number;
  state: string;
  stateReason: string | null;
  closedAt: string | null;
}

export interface MilestoneInput {
  number: number;
  state: string;
  dueOn: string | null;
}

export interface AggregateInput {
  project: { id: string; fullName: string };
  now: string;
  /** WBS の状態。none：要件定義書が見つからなかった ／ pending：まだ作っていない ／ ready：機能がある */
  plan: "none" | "pending" | "ready";
  features: FeatureInput[];
  sessions: SessionInput[];
  usage: UsageInput[];
  /** セッションのコミット */
  sessionCommits: { sessionId: string; sha: string }[];
  commitLinks: CommitLinkInput[];
  branchLinks: { branch: string; featureId: string | null }[];
  /** Issue・PR と機能の対応 */
  taskLinks: { kind: "issue" | "pr"; number: number; featureId: string | null }[];
  issues: IssueInput[];
  milestones: MilestoneInput[];
  /** エージェントの機能の申告（ADR 0019）。古いテストでは省略 */
  marks?: MarkInput[];
  /** ターン（プロンプト）ごとの時刻とトークン。作業を機能に割り当てるのに使う（attribution.ts）。古いテストでは省略 */
  turns?: TurnInput[];
  /**
   * プロンプトごとの開始時刻とトークン（入力・キャッシュ・出力の合計）。AC（使った金額）をプロンプトがあった日に配るのに使う（ADR 0024）。
   * 省略すると、セッションの金額はセッションを始めた時刻にまとめて数える
   */
  turnTimes?: { sessionId: string; at: string; tokens: number | null }[];
  /** GitHub に push されたコミット（commit_refs）。エージェントの完了の申告を確定するのに使う。古いテストでは省略 */
  pushes?: { sha: string; pushedAt: string }[];
  /**
   * あと何日に使う値（ADR 0023）。days：作業日（プロンプトかコミットがあった日。日本時間）と作業時間 ／
   * rates：1 FP あたりのプロンプト回数と1回あたりの時間 ／ deadline：入力された納期（日付）。
   * 省略すると、作業日はセッションから出し、rates と納期はなしにする
   */
  pace?: {
    days: WorkDay[];
    deadline: string | null;
    /** このリポジトリで作業したことのある人の、すべてのリポジトリでの作業日（ADR 0027）。リポジトリの記録で学べないときに使う */
    accountDays?: WorkDay[][];
  };
  /** プロンプト回数で見積もるための値（ADR 0025）。省くと、AI が要件定義書から出した見積もりだけを使う */
  promptRates?: PromptRates | null;
  /** 日ごとの監督時間（日本時間の日付）。EVM の人の時間の実績（ADR 0025） */
  supervision?: { date: string; seconds: number }[];
  /** 予定（PV）のベースライン（ADR 0024）。なければ PV を出さない */
  baseline?: Baseline | null;
  /** 最新の要件定義書（WBS）の版。ベースラインを作り直すかの判断に使う */
  wbsVersionId?: string | null;
}

/** 作業日を、セッションの開始時刻から出す（pace がないとき） */
/**
 * 使った金額を、いつ使ったかに配る（AC の推移。ADR 0024）。
 * セッションの金額を、そのセッションのプロンプトにトークンの比で配る（トークンが分からなければプロンプトの数で等分）。
 * プロンプトの記録がないセッションは、始めた時刻にまとめて数える。何日も続くセッションの金額を、始めた日に全部入れないため
 */
export function costEvents(sessions: readonly SessionInput[], turns: readonly { sessionId: string; at: string; tokens: number | null }[] | undefined): { at: number; micro: number }[] {
  const bySession = new Map<string, { at: string; tokens: number | null }[]>();
  for (const t of turns ?? []) bySession.set(t.sessionId, [...(bySession.get(t.sessionId) ?? []), t]);
  const out: { at: number; micro: number }[] = [];
  for (const s of sessions) {
    const cost = s.costMicro ?? 0;
    if (cost === 0) continue;
    const ts = bySession.get(s.id) ?? [];
    if (ts.length === 0) {
      out.push({ at: Date.parse(s.startedAt), micro: cost });
      continue;
    }
    const known = ts.every((t) => t.tokens !== null) && ts.some((t) => (t.tokens ?? 0) > 0);
    const total = known ? ts.reduce((a, t) => a + (t.tokens ?? 0), 0) : ts.length;
    // 端数は最後のプロンプトに寄せ、合計がセッションの金額と一致するようにする
    let given = 0;
    ts.forEach((t, i) => {
      const micro = i === ts.length - 1 ? cost - given : Math.round((cost * (known ? (t.tokens ?? 0) : 1)) / total);
      given += micro;
      out.push({ at: Date.parse(t.at), micro });
    });
  }
  return out;
}

export function workDaysFromSessions(sessions: readonly SessionInput[]): WorkDay[] {
  const byDay = new Map<string, number>();
  for (const s of sessions) byDay.set(jstDay(s.startedAt), (byDay.get(jstDay(s.startedAt)) ?? 0) + s.activeSeconds);
  return [...byDay.entries()].map(([date, activeSeconds]) => ({ date, activeSeconds }));
}

export interface MarkInput {
  sessionId: string;
  turnIndex: number;
  /** 番号から機能を引けなかったときは null */
  featureId: string | null;
  kind: "declare" | "complete";
  at: string;
}

export interface StateResult {
  state: FeatureState;
  /** 完了した時刻（完了でなければ null） */
  doneAt: string | null;
  source: "user" | "issue" | "agent" | "auto" | "activity";
  /** 作業中のうち完了候補か（エージェントの申告の push 待ち、または仕上げらしいコミットがあり、まだ7日たっていない） */
  candidate: boolean;
  /** 今の状態になった時刻の目安。完了なら doneAt、作業中なら（前の完了のあとの）最初の作業、完了候補なら候補になった時刻 */
  since: string | null;
}

/** 機能の状態（ADR 0012 §3） */
export function featureState(
  f: FeatureInput,
  ctx: {
    activity: string[];
    commits: CommitLinkInput[];
    issues: IssueInput[];
    now: string;
    /**
     * エージェントの完了の申告を確定させる、この機能のコミットが push された最後の時刻（ADR 0019 §5）。
     * undefined なら確定を待たない（古いテスト）。null なら push がまだなので確定しない
     */
    pushedAt?: string | null;
    /** コミットを除いた作業（申告・セッションの開始）。完了の申告を取り消すかに使う。省略すると activity */
    sessionActivity?: string[];
  },
): StateResult {
  const last = ctx.activity.reduce<string | null>((m, t) => (m === null || t > m ? t : m), null);
  // 作業中になった時刻：ある時刻（前の完了）より後の、最初の作業
  const firstAfter = (t: string | null) => ctx.activity.filter((a) => t === null || a > t).reduce<string | null>((m, a) => (m === null || a < m ? a : m), null);
  const r = (state: FeatureState, doneAt: string | null, source: StateResult["source"], since: string | null, candidate = false): StateResult => ({ state, doneAt, source, candidate, since });
  if (f.userState === "done") return r("done", f.userStateAt, "user", f.userStateAt);
  if (f.userState === "doing") return r("doing", null, "user", f.userStateAt);
  // 前に完了とされた時刻（このあとに作業が来て作業中に戻ったとき、作業中になった時刻を出すのに使う）
  let reopenedAfter: string | null = null;
  const linkedIssues = ctx.issues.filter((i) => i.state !== "deleted");
  if (linkedIssues.length > 0 && linkedIssues.every((i) => i.state === "closed" && i.stateReason !== "not_planned" && i.stateReason !== "duplicate")) {
    const doneAt = linkedIssues.reduce<string | null>((m, i) => (i.closedAt !== null && (m === null || i.closedAt > m) ? i.closedAt : m), null);
    // 完了の後に作業がまた来たら作業中に戻す
    if (last === null || doneAt === null || last <= doneAt) return r("done", doneAt, "issue", doneAt);
    reopenedAfter = doneAt;
  }
  // エージェントの完了の申告（MCP）。申告のあとに別の作業が始まっていなければ完了。ユーザーの直しと Issue の次に強い。
  // 完了を申告したあとのコミット（申告してからコミットするのはふつう）では取り消さない。確定は push されてから（ADR 0019 §5）
  const agent = f.agentDoneAt ?? null;
  const lastSession = (ctx.sessionActivity ?? ctx.activity).reduce<string | null>((m, t) => (m === null || t > m ? t : m), null);
  if (agent !== null && (lastSession === null || lastSession <= agent)) {
    if (ctx.pushedAt === undefined) return r("done", agent, "agent", agent);
    if (ctx.pushedAt !== null) {
      const doneAt = ctx.pushedAt > agent ? ctx.pushedAt : agent;
      return r("done", doneAt, "agent", doneAt);
    }
    // 申告はあったが push 待ち：完了候補
    return r("doing", null, "agent", agent, true);
  }
  if (agent !== null && reopenedAfter === null) reopenedAfter = agent;
  if (last === null) return r("todo", null, "activity", null);
  const quiet = Date.parse(ctx.now) - Date.parse(last) >= AUTO_DONE_QUIET_DAYS * DAY_MS;
  const recent = [...ctx.commits].filter((c) => c.committedAt !== null).sort((a, b) => (b.committedAt ?? "").localeCompare(a.committedAt ?? "")).slice(0, 3);
  const finishing = recent.filter((c) => (c.finishing ?? 0) >= AUTO_DONE_FINISHING);
  if (quiet && finishing.length > 0) return r("done", last, "auto", last);
  // 仕上げらしいコミットがあり、まだ7日たっていない：完了候補（そのまま7日たてば自動で完了）
  if (finishing.length > 0) {
    const at = finishing.reduce<string | null>((m, c) => (c.committedAt !== null && (m === null || c.committedAt > m) ? c.committedAt : m), null);
    return r("doing", null, "auto", at, true);
  }
  return r("doing", null, "activity", firstAfter(reopenedAfter));
}

interface Task extends TaskRow {
  estMicro: number | null;
  doneAt: string | null;
  /** 最初の作業の時刻（EV の 0/50/100 に使う） */
  startedAt: string | null;
}

export function aggregate(input: AggregateInput): DashboardData {
  const nowMs = Date.parse(input.now);

  // ここまでいくら（WBS がなくても出す） -------------------------------------------------
  let spentMicro = 0;
  let unknownCostSessions = 0;
  let unreadUsageSessions = 0;
  for (const s of input.sessions) {
    if (s.costMicro === null) {
      unknownCostSessions += 1;
      if (s.usageUnread === true) unreadUsageSessions += 1;
    } else spentMicro += s.costMicro;
  }

  // 見積もりの単価：このプロジェクトで一番使っているモデル
  const costByModel = new Map<string, number>();
  for (const u of input.usage) costByModel.set(u.modelId, (costByModel.get(u.modelId) ?? 0) + (u.costMicro ?? 0));
  const refModel = [...costByModel.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  const refPrice = refModel === null ? null : findPrice(refModel, new Date(input.now));
  // 機能の見積もり（ADR 0025）：X回（複雑度ごと）× 1回あたりの実績。1回あたりの AI コストがまだなければ、
  // AI が要件定義書から出した見積もり（トークン）を、このプロジェクトで一番使っているモデルの単価で金額にする
  const rates = input.promptRates ?? null;
  const promptEst = new Map(rates === null ? [] : input.features.map((f) => [f.id, estimateFeature(f.fp ?? null, rates)] as const));
  const estMicro = (f: FeatureInput): number | null => {
    const p = promptEst.get(f.id)?.aiMicro;
    if (p != null) return p;
    return refPrice === null || f.estTokensIn === null || f.estTokensOut === null
      ? null
      : (f.estTokensIn * refPrice.inputPerMtok + f.estTokensOut * refPrice.outputPerMtok) / 1_000_000;
  };

  // 機能ごとに集計する ---------------------------------------------------------------
  const attribution = attributeWork(input);
  const usageBySession = new Map<string, UsageInput[]>();
  for (const u of input.usage) usageBySession.set(u.sessionId, [...(usageBySession.get(u.sessionId) ?? []), u]);
  const commitsByFeature = new Map<string, CommitLinkInput[]>();
  for (const c of input.commitLinks) if (c.featureId !== null) commitsByFeature.set(c.featureId, [...(commitsByFeature.get(c.featureId) ?? []), c]);
  const issueByNumber = new Map(input.issues.map((i) => [i.number, i]));
  const issuesByFeature = new Map<string, IssueInput[]>();
  for (const t of input.taskLinks) {
    const i = t.kind === "issue" && t.featureId !== null ? issueByNumber.get(t.number) : undefined;
    if (i !== undefined && t.featureId !== null) issuesByFeature.set(t.featureId, [...(issuesByFeature.get(t.featureId) ?? []), i]);
  }

  const tasks = new Map<string, Task>();
  for (const f of input.features) {
    tasks.set(f.id, {
      kind: "feature",
      id: f.id,
      number: f.ordinal,
      title: f.name,
      description: f.description ?? null,
      lastActivityAt: null,
      url: null,
      state: "todo",
      stateSource: "activity",
      candidate: false,
      stateSince: null,
      costMicro: 0,
      unknownCostSessions: 0,
      activeSeconds: 0,
      sessions: 0,
      failedSessions: 0,
      models: [],
      closedAt: null,
      estMicro: estMicro(f),
      doneAt: null,
      startedAt: null,
    });
  }
  const unlinked = { sessions: 0, costMicro: 0 };
  const activity = new Map<string, string[]>();
  const sessionsByFeature = new Map<string, string[]>();
  const modelTokens = new Map<string, Map<string, number>>();
  // 申告のあるセッションでは、申告の時刻を作業の時刻にする（完了を申告したあとの同じセッションの開始で、取り消さないため）
  const declaredAt = new Map<string, string[]>();
  for (const m of input.marks ?? []) {
    if (m.kind !== "declare" || m.featureId === null) continue;
    const k = `${m.sessionId}\u0000${m.featureId}`;
    declaredAt.set(k, [...(declaredAt.get(k) ?? []), m.at]);
  }
  for (const s of input.sessions) {
    const shares = (attribution.sessionShares.get(s.id) ?? []).filter(([f]) => tasks.has(f));
    if (shares.length === 0) {
      unlinked.sessions += 1;
      unlinked.costMicro += s.costMicro ?? 0;
      continue;
    }
    // 機能が分からないプロンプトの分は、一覧にない作業に数える
    let given = 0;
    for (const [id, w] of shares) {
      const t = tasks.get(id) as Task;
      t.sessions += 1;
      t.activeSeconds += Math.round(s.activeSeconds * w);
      if (s.failed) t.failedSessions += 1;
      if (s.costMicro === null) t.unknownCostSessions += 1;
      else {
        t.costMicro += Math.round(s.costMicro * w);
        given += Math.round(s.costMicro * w);
      }
      // 申告がなければ、その機能に割り当てた最初のターン（ターンの記録がなければセッションの開始）
      const at = declaredAt.get(`${s.id}\u0000${id}`) ?? [attribution.firstTurnAt.get(`${s.id}\u0000${id}`) ?? s.startedAt];
      activity.set(id, [...(activity.get(id) ?? []), ...at]);
      sessionsByFeature.set(id, [...(sessionsByFeature.get(id) ?? []), s.id]);
      const byModel = modelTokens.get(id) ?? new Map<string, number>();
      for (const u of usageBySession.get(s.id) ?? []) byModel.set(u.modelId, (byModel.get(u.modelId) ?? 0) + u.outputTokens * w);
      modelTokens.set(id, byModel);
    }
    if (s.costMicro !== null && s.costMicro - given > shares.length) {
      unlinked.sessions += 1;
      unlinked.costMicro += s.costMicro - given;
    }
  }
  // エージェントの完了の申告：MCP の記録（agentDoneAt）と、チャットの申告の遅いほう
  const markDoneAt = new Map<string, string>();
  for (const m of input.marks ?? []) {
    if (m.kind !== "complete" || m.featureId === null) continue;
    const prev = markDoneAt.get(m.featureId);
    if (prev === undefined || m.at > prev) markDoneAt.set(m.featureId, m.at);
  }
  // 機能のコミットが push された最後の時刻（セッションのコミット ＋ 機能に対応づいたコミット）
  const pushedAtBySha = new Map((input.pushes ?? []).map((p) => [p.sha, p.pushedAt]));
  const commitsOfSession = new Map<string, string[]>();
  for (const c of input.sessionCommits) commitsOfSession.set(c.sessionId, [...(commitsOfSession.get(c.sessionId) ?? []), c.sha]);
  const pushedAtOf = (featureId: string): string | null => {
    const shas = [...(sessionsByFeature.get(featureId) ?? []).flatMap((sid) => commitsOfSession.get(sid) ?? []), ...(commitsByFeature.get(featureId) ?? []).map((c) => c.sha)];
    return shas.reduce<string | null>((m, sha) => {
      const p = pushedAtBySha.get(sha);
      return p !== undefined && (m === null || p > m) ? p : m;
    }, null);
  };
  for (const f of input.features) {
    const t = tasks.get(f.id);
    if (t === undefined) continue;
    const commits = commitsByFeature.get(f.id) ?? [];
    const sessionActs = activity.get(f.id) ?? [];
    const acts = [...sessionActs, ...commits.flatMap((c) => (c.committedAt === null ? [] : [c.committedAt]))];
    const mark = markDoneAt.get(f.id);
    const reported = f.agentDoneAt ?? null;
    const agentDoneAt = mark === undefined ? reported : reported === null || mark > reported ? mark : reported;
    const st = featureState(
      { ...f, agentDoneAt },
      {
        activity: acts,
        commits,
        issues: issuesByFeature.get(f.id) ?? [],
        now: input.now,
        sessionActivity: sessionActs,
        ...(input.pushes === undefined ? {} : { pushedAt: pushedAtOf(f.id) }),
      },
    );
    t.state = st.state;
    t.stateSource = st.source;
    t.candidate = st.candidate;
    t.stateSince = st.since;
    t.doneAt = st.doneAt;
    t.startedAt = acts.reduce<string | null>((m, a) => (m === null || a < m ? a : m), null);
    t.closedAt = st.doneAt;
    // 最後に動いた時刻：作業・コミット・手で直した時刻のいちばん新しいもの
    t.lastActivityAt = [...acts, ...(f.userStateAt === null ? [] : [f.userStateAt])].reduce<string | null>((m, a) => (m === null || a > m ? a : m), null);
    t.models = [...(modelTokens.get(f.id) ?? new Map<string, number>()).entries()].sort((a, b) => b[1] - a[1]).map(([m]) => m);
  }

  const all = [...tasks.values()];
  const done = all.filter((t) => t.state === "done");
  const open = all.filter((t) => t.state !== "done");
  const credit = (t: Task) => creditAt(t, nowMs);
  // 監督工数の見積もり（秒）：X回 × 1回あたりの監督時間（ADR 0025）。見積もりの値がなければ出さない
  const humanEst = new Map<string, number>();
  for (const f of input.features) {
    const p = promptEst.get(f.id);
    if (p !== undefined && tasks.has(f.id)) humanEst.set(f.id, p.superviseSeconds);
  }

  // DeployCast を使い始めた時刻（最初のセッション）。これより前の作業は AC（使った金額）がわからないので、CPI からは外す
  const adoptedMs = input.sessions.reduce<number | null>((min, s) => {
    const t = Date.parse(s.startedAt);
    return min === null || t < min ? t : min;
  }, null);

  // あといくら（EVM の考え方） -----------------------------------------------------------
  let remaining: DashboardData["remaining"];
  let remainingTokens: DashboardData["remainingTokens"] = null;
  if (input.plan === "none") remaining = { kind: "insufficient", reason: "要件定義書が見つからないため、ここまでの金額だけを表示しています" };
  else if (input.plan === "pending" || all.length === 0) remaining = { kind: "insufficient", reason: "Claude Code か Codex で作業すると、要件定義書から機能の一覧をつくって計算します" };
  else if (refPrice === null || all.some((t) => t.estMicro === null)) remaining = { kind: "insufficient", reason: "Claude Code か Codex で作業すると計算できます" };
  else {
    // EV：終わった機能の見積もりの合計。AC：これまでに実際に使った AI の金額の全部（トークン × API の単価。
    // どの機能か分からない作業も含める。対応づけが追いつかなくても、使った分は必ず数に入れる）
    // EV は 0/50/100（未着手 0、作業中 50%、完了 100%。ADR 0024）
    // 使い始める前に終わっていた分は、AC がないので外す（途中から使い始めても、CPI がよく見えすぎないように）
    const evBefore = adoptedMs === null ? 0 : all.reduce((a, t) => a + (t.estMicro ?? 0) * creditAt(t, adoptedMs - 1), 0);
    const ev = all.reduce((a, t) => a + (t.estMicro ?? 0) * credit(t), 0) - evBefore;
    const ac = spentMicro;
    const cpi = ev > 0 && ac > 0 ? Math.min(CPI_MAX, Math.max(CPI_MIN, ev / ac)) : 1;
    // あといくら ＝（BAC − EV）÷ CPI。終わっていない分の見積もりを、CPI で実績に合わせる
    const micro = all.reduce((a, t) => a + (t.estMicro ?? 0) * (1 - credit(t)), 0) / cpi;
    remaining = { kind: "ok", value: { micro: Math.round(micro), basis: ev > 0 && ac > 0 ? "actuals" : "estimate" } };
    const left = new Map(all.map((t) => [t.id, 1 - credit(t)]));
    remainingTokens = {
      in: Math.round(input.features.reduce((a, f) => a + (f.estTokensIn ?? 0) * (left.get(f.id) ?? 0), 0) / cpi),
      out: Math.round(input.features.reduce((a, f) => a + (f.estTokensOut ?? 0) * (left.get(f.id) ?? 0), 0) / cpi),
    };
  }
  const totalAtCompletion: Estimate<number> =
    remaining.kind === "ok" ? { kind: "ok", value: spentMicro + remaining.value.micro } : remaining;

  // あと何日：残りの作業量 ÷ 進むペース（ADR 0023） ------------------------------------------
  // 前の式（あといくら ÷ 直近14日の1日あたりの利用額）は、比べるために研究データにだけ残す
  const windowStart = nowMs - PACE_WINDOW_DAYS * DAY_MS;
  const recent = input.sessions.filter((s) => Date.parse(s.startedAt) >= windowStart && Date.parse(s.startedAt) <= nowMs);
  const activeDays = new Set(recent.map((s) => s.startedAt.slice(0, 10))).size;
  const spent14 = recent.reduce((a, s) => a + (s.costMicro ?? 0), 0);
  const daysLeftSpend =
    remaining.kind === "ok" && activeDays >= PACE_MIN_ACTIVE_DAYS && spent14 > 0 ? remaining.value.micro / (spent14 / PACE_WINDOW_DAYS) : null;

  const today = jstDay(input.now);
  // 作業のペース：リポジトリの記録 → このリポジトリで作業した人のアカウントのペース → 毎日2時間の前提（ADR 0027）
  const projectProfile = learnPace(input.pace?.days ?? workDaysFromSessions(input.sessions), today);
  const accountProfile = projectProfile.learned ? null : combinePaces((input.pace?.accountDays ?? []).map((d) => learnPace(d, today)));
  const profile = accountProfile ?? projectProfile;
  const paceSource: "project" | "accounts" | "assumed" = projectProfile.learned ? "project" : accountProfile !== null ? "accounts" : "assumed";
  const doneIds = new Set(done.map((t) => t.id));
  const work =
    input.plan === "ready" && all.length > 0
      ? remainingWork(
          input.features
            .filter((f) => tasks.has(f.id))
            .map((f) => {
              const p = promptEst.get(f.id);
              return { done: doneIds.has(f.id), fp: f.fp ?? null, bottomupMinutes: f.bottomupMinutes ?? null, estHours: p === undefined ? null : p.workSeconds / 3600 };
            }),
          profile,
        )
      : null;
  const finish = work === null ? null : projectFinish(work.workDays, profile, today);
  let daysLeft: DashboardData["daysLeft"];
  if (input.plan === "none") daysLeft = { kind: "insufficient", reason: "要件定義書が見つからないため、ここまでの金額だけを表示しています" };
  else if (input.plan === "pending" || all.length === 0) daysLeft = { kind: "insufficient", reason: "Claude Code か Codex で作業すると、要件定義書から機能の一覧をつくって計算します" };
  else if (work === null || finish === null) daysLeft = { kind: "insufficient", reason: "Claude Code か Codex で作業すると計算できます" };
  else
    daysLeft = {
      kind: "ok",
      value: { calendarDays: finish.calendarDays, workDays: work.workDays, finishOn: finish.finishOn, basis: work.basis, assumedDaily: !profile.learned },
    };
  const projectedFinish = finish === null ? null : new Date(Date.parse(`${finish.finishOn}T23:59:59+09:00`)).toISOString();
  const pace: DashboardData["pace"] =
    input.plan === "ready"
      ? {
          basis: work?.basis ?? null,
          remainingWorkDays: work?.workDays ?? null,
          remainingWorkHours: work?.hours ?? null,
          workFrequency: profile.workFrequency,
          weekdays: profile.weekdays,
          hoursPerWorkday: profile.hoursPerWorkday,
          learned: profile.learned,
          source: paceSource,
          fpPerWorkday: work?.fpPerWorkday ?? null,
          promptRates: rates,
          doneFp: work?.doneFp ?? 0,
          openFp: work?.openFp ?? 0,
          workedDays: profile.workedDays,
          startDate: profile.startDate,
          daysLeftSpend,
        }
      : null;

  // 納期：入力された納期。なければ、期日つきの開いているマイルストーンのうち一番近いもの
  const upcoming = input.milestones
    .filter((m) => m.state === "open" && m.dueOn !== null)
    .sort((a, b) => (a.dueOn ?? "").localeCompare(b.dueOn ?? ""))[0];
  const due: { dueOn: string; source: "user" | "milestone" } | null =
    input.pace?.deadline != null
      ? { dueOn: input.pace.deadline, source: "user" }
      : upcoming?.dueOn != null
        ? { dueOn: jstDay(upcoming.dueOn), source: "milestone" }
        : null;
  const deadline: DashboardData["deadline"] =
    due === null || open.length === 0
      ? null
      : finish === null || work === null
        ? { ...due, outlook: "unknown", slackDays: null, lateDays: null, neededDaysPerWeek: null }
        : { ...due, ...compareDeadline(finish.finishOn, work.workDays, due.dueOn, today) };

  // モデル -------------------------------------------------------------------------
  const models = new Map<string, ModelRow & { doneCost: number; doneCount: number }>();
  for (const u of input.usage) {
    const m = models.get(u.modelId) ?? {
      modelId: u.modelId,
      costMicro: 0,
      outputTokens: 0,
      tasks: 0,
      avgCostPerDoneTaskMicro: null,
      acceptanceRate: null,
      finishedTasks: 0,
      doneCost: 0,
      doneCount: 0,
    };
    m.costMicro += u.costMicro ?? 0;
    m.outputTokens += u.outputTokens;
    models.set(u.modelId, m);
  }
  for (const t of all) {
    const m = t.models[0] === undefined ? undefined : models.get(t.models[0]);
    if (m === undefined) continue;
    m.tasks += 1;
    if (t.state !== "done") continue;
    m.doneCost += t.costMicro;
    m.doneCount += 1;
  }
  const modelRows: ModelRow[] = [...models.values()]
    .sort((a, b) => b.costMicro - a.costMicro)
    .map(({ doneCost, doneCount, ...m }) => ({ ...m, avgCostPerDoneTaskMicro: doneCount === 0 ? null : Math.round(doneCost / doneCount) }));

  // 推移：直近30日（記録がそれより新しければ、最初の記録の前日から） -------------------------------------
  const firstSession = input.sessions.reduce<number | null>((min, s) => {
    const t = Date.parse(s.startedAt);
    return min === null || t < min ? t : min;
  }, null);
  const baseline = input.baseline ?? null;
  // 予定（PV）の線は作業を始めた日から引くので、その日も入るようにする（長くても DAILY_MAX_DAYS 日）
  const firstDay = Math.min(
    firstSession === null ? nowMs : Math.floor(firstSession / DAY_MS) * DAY_MS - DAY_MS,
    // 作業を始めた日の始め（日本時間 0時）より前の点が1つ入るようにする
    baseline === null ? nowMs : Date.parse(`${baseline.startOn}T00:00:00Z`) - 2 * DAY_MS,
  );
  const startDay = Math.max(nowMs - ((baseline === null ? DAILY_DAYS : DAILY_MAX_DAYS) - 1) * DAY_MS, firstDay);
  const supervision = input.supervision ?? [];
  // 今の見積もり（機能ごとの AI の料金・監督の時間）
  const estKnown = input.plan === "ready" && all.length > 0 && all.every((t) => t.estMicro !== null);
  const estHumanKnown = input.plan === "ready" && all.length > 0 && humanEst.size > 0;
  // EV は、ベースラインに固定した機能ごとの予算額で数える（PV と同じ金額の基準。ADR 0024）。ベースラインがなければ今の見積もり
  const budgetAi = (x: Task) => (baseline === null ? (x.estMicro ?? 0) : (baseline.budgets.get(x.id)?.aiMicro ?? 0));
  const budgetHuman = (x: Task) => (baseline === null ? (humanEst.get(x.id) ?? 0) : (baseline.budgets.get(x.id)?.humanSeconds ?? 0));
  const evKnown = baseline === null ? estKnown : baseline.bacAiMicro !== null;
  const humanKnown = baseline === null ? estHumanKnown : baseline.bacHumanSeconds !== null;
  const evAt = (at: number) => ({
    aiMicro: evKnown ? Math.round(all.reduce((a, x) => a + budgetAi(x) * creditAt(x, at), 0)) : null,
    humanSeconds: humanKnown ? Math.round(all.reduce((a, x) => a + budgetHuman(x) * creditAt(x, at), 0)) : null,
  });
  const spent = costEvents(input.sessions, input.turnTimes);
  const daily: DailyPoint[] = [];
  for (let t = startDay; t <= nowMs + 1; t += DAY_MS) {
    const end = Math.min(t + DAY_MS - 1, nowMs);
    const date = new Date(end).toISOString();
    const pv = baseline === null ? null : pvAt(baseline, end);
    const ev = evAt(end);
    daily.push({
      date,
      spentMicro: spent.reduce((a, x) => a + (x.at <= end ? x.micro : 0), 0),
      done: done.filter((x) => x.doneAt !== null && Date.parse(x.doneAt) <= end).length,
      total: all.length,
      evMicro: ev.aiMicro,
      evHumanSeconds: ev.humanSeconds,
      humanSeconds: supervision.reduce((a, x) => a + (x.date <= jstDay(date) ? x.seconds : 0), 0),
      pvMicro: pv?.aiMicro ?? null,
      pvHumanSeconds: pv?.humanSeconds ?? null,
    });
  }

  // 予定・出来高・実コスト（ADR 0024） ---------------------------------------------------
  // PV の出発点は、このリポジトリで開発を始めた日の始め（日本時間 0時）に 0
  const evNow = evAt(nowMs);
  const evBefore = adoptedMs === null ? null : evAt(adoptedMs - 1);
  const todayPv = baseline === null ? null : pvAt(baseline, nowMs);
  const evm: DashboardData["evm"] =
    input.plan === "ready" && all.length > 0
      ? {
          bacMicro: baseline === null ? (estKnown ? all.reduce((a, x) => a + (x.estMicro ?? 0), 0) : null) : baseline.bacAiMicro,
          bacHumanSeconds: baseline === null ? (estHumanKnown ? Math.round([...humanEst.values()].reduce((a, b) => a + b, 0)) : null) : baseline.bacHumanSeconds,
          evMicro: evNow.aiMicro ?? 0,
          evHumanSeconds: evNow.humanSeconds ?? 0,
          adoptedAt: adoptedMs === null ? null : new Date(adoptedMs).toISOString(),
          evBeforeMicro: evBefore?.aiMicro ?? 0,
          evBeforeHumanSeconds: evBefore?.humanSeconds ?? 0,
          acHumanSeconds: supervision.reduce((a, x) => a + x.seconds, 0),
          start: projectProfile.startDate === null ? null : { on: projectProfile.startDate },
          estimate: {
            bacMicro: estKnown ? all.reduce((a, x) => a + (x.estMicro ?? 0), 0) : null,
            bacHumanSeconds: estHumanKnown ? Math.round([...humanEst.values()].reduce((a, b) => a + b, 0)) : null,
            features: all.map((x) => ({ id: x.id, aiMicro: x.estMicro, humanSeconds: humanEst.has(x.id) ? Math.round(humanEst.get(x.id) ?? 0) : null })),
          },
          pvMicro: todayPv?.aiMicro ?? null,
          pvHumanSeconds: todayPv?.humanSeconds ?? null,
          pvStart: baseline === null ? null : (({ at, aiMicro, humanSeconds }) => ({ at, pvMicro: aiMicro, pvHumanSeconds: humanSeconds }))(pvStart(baseline)),
          pvFuture: baseline === null ? [] : futurePv(baseline, today).map((p) => ({ date: p.date, pvMicro: p.aiMicro, pvHumanSeconds: p.humanSeconds })),
          baseline:
            baseline === null
              ? null
              : { createdAt: baseline.createdAt, startOn: baseline.startOn, finishOn: baseline.finishOn, finishSource: baseline.finishSource, reason: baseline.reason },
        }
      : null;

  const rank = { doing: 0, todo: 1, done: 2 } as const;
  const order = (a: Task, b: Task) =>
    rank[a.state] - rank[b.state] || (a.state === "done" ? (b.doneAt ?? "").localeCompare(a.doneAt ?? "") : a.number - b.number);

  return {
    project: input.project,
    asOf: input.now,
    plan: input.plan,
    spentMicro,
    remaining,
    remainingTokens,
    totalAtCompletion,
    daysLeft,
    deadline,
    pace,
    evm,
    progress: { done: done.length, open: open.length, excluded: 0 },
    unlinked,
    unknownCostSessions,
    unreadUsageSessions,
    tasks: all.sort(order).map(({ estMicro: _e, doneAt: _d, startedAt: _s, ...t }) => t),
    milestones: input.milestones.map((m) => ({ number: m.number, title: null, dueOn: m.dueOn, url: `https://github.com/${input.project.fullName}/milestone/${m.number}` })),
    models: modelRows,
    daily,
    projectedFinish,
  };
}
