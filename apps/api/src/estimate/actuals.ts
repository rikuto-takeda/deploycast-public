/**
 * 機能ごとの実績を計算して残す（ACEM の γ を求めるため。ADR 0011 §1.1）。
 * 割り当ては画面と同じ（attribution.ts の attributeWork）。毎日の予測の記録のときに、プロジェクトごとに計算し直す。
 *
 * 「1回目の作業」のトークン（ACEM の γ に使う）は、却下の信号がないターンの分とする（方法の版 ACTUALS_METHOD_VERSION）。
 * 却下の信号：中断された・完了しなかったツール呼び出しがある・auto モードで自動拒否された
 *
 * 手戻り（ADR 0013）：CLI が git blame で数えた「書いてから14日以内に書き換えられた行」を、元のコミットの機能に数える。
 * 元のコミットの機能は、コミットの対応づけ → そのコミットを含むセッションの機能、の順で決める。機能が決まらない行は数えない
 *
 * やり直しの種類（ADR 0015）：人の却下による修正（human_fix）と分類されたターンも「1回目の作業」から除く（版 2026-10-08.2）。
 * あわせて、CLI からの判定（人の却下・仕様変更のターン数、AI の自己修正の回数）と、Git からの信号（修正依頼・CI の失敗・revert・
 * 要件定義書の更新）を機能ごとに並べて残す。判定が正しいかを別の角度から確かめるため
 *
 * トークンの分からないターン（ADR 0011 §1.1。版 2026-10-21.1）：却下の信号があるターンと、読み取れていて使用量が0のセッションは、
 * トークンがなくても base_known を落とさない
 *
 * AI を呼ばなかったターン（版 2026-11-01.1）：トークンが null でも、同じセッションのあとのターンにトークンがあれば 0 とし、base_known を落とさない。
 * 1回目の作業のトークンは、ターンの機能の割合で分ける（全体と同じ分け方。一番大きい機能にまとめると全体を上回ることがあった）
 *
 * 割り当て（ADR 0030 §1。版 2026-10-16.1）：申告は declare から complete まで。機能が分からないターンの分は一覧にない作業。
 * 最後のコミットから12時間以上たったターンは、セッションの機能に寄せない（ADR 0030 §4。版 2026-10-21.2）
 *
 * プロンプトの単位（ADR 0010 §5。版 2026-10-08.3）：プロンプトはターン単位で機能に割り当てる。1つのセッションで複数の機能を
 * 作ったときは、セッションの使用量・金額・作業時間をターンのトークンの割合で分ける。あわせて、新規の指示とやり直しの数、
 * 1プロンプトあたりのトークン（平均・中央値・ばらつき）、監督時間、行数（言語別）を残す
 */
import { all } from "../db.ts";
import { recordFeatureCoverage } from "./coverage.ts";
import { recordTurnFeatures } from "./history.ts";
import type { AggregateInput } from "../domain/aggregate.ts";
import { type Attribution, attributeWork, type TurnAttribution, turnKey, zeroSkippedTurns } from "../domain/attribution.ts";

export const ACTUALS_METHOD_VERSION = "2026-11-01.2";

interface UsageRow {
  session_id: string;
  model_id: string;
  tokens_in: number;
  tokens_out: number;
  tokens_cache_read: number;
  tokens_cache_write_5m: number;
  tokens_cache_write_1h: number;
  cost_microusd: number | null;
}

interface TurnRow {
  session_id: string;
  interrupted: number | null;
  tools_not_completed: number | null;
  auto_denials: number | null;
  tokens_in: number | null;
  tokens_out: number | null;
  tokens_cache_read: number | null;
  tokens_cache_write: number | null;
  /** ここから下は ADR 0015。古い記録・テストでは省略 */
  self_corrections?: number | null;
  prompt_check?: string | null;
  /** turn_intents の分類（分類していなければ null） */
  intent?: string | null;
  /** ここから下はターン単位の割り当てと、1プロンプトあたりの集計に使う。古いテストでは省略 */
  turn_index?: number;
  started_at?: string;
  ended_at?: string | null;
  requests?: number | null;
  /** AI が動いていた時間に使う（schemaVersion 5。古い記録・テストでは省略か NULL） */
  permission_wait_seconds?: number | null;
  last_event_at?: string | null;
  thinking_tokens?: number | null;
  compactions?: number | null;
  auto_compactions?: number | null;
  /** そのターンで一番大きかった文脈（入力＋キャッシュ）。論文どおりの ACEM で、持ち越した文脈に使う */
  max_context_tokens?: number | null;
}

/** Git からの信号（ADR 0015 §4） */
export interface GitSignals {
  reviews: { pr_number: number; state: string }[];
  checks: { pr_number: number | null; head_sha: string; conclusion: string | null }[];
  prs: { number: number; reverted_at: string | null }[];
  wbsVersions: { created_at: string }[];
}

const NO_GIT: GitSignals = { reviews: [], checks: [], prs: [], wbsVersions: [] };
const CI_FAILED = new Set(["failure", "timed_out"]);

/** 機能ごとの、CLI からの判定と Git からの信号。CLI 側は記録がなければ null */
export interface FeatureChecks {
  turns: number;
  turnsHumanFix: number | null;
  turnsSpecChange: number | null;
  selfCorrections: number | null;
  gitChangesRequested: number;
  gitCiFailures: number;
  gitReverts: number;
  specUpdates: number;
}

interface CommitStatRow {
  session_id: string;
  sha: string;
  lines_added: number;
  /** ここから下はターン単位の割り当てと行数の集計に使う。古いテストでは省略 */
  lines_deleted?: number;
  authored_at?: string;
  files_changed?: number | null;
}

interface LangRow {
  session_id: string;
  sha: string;
  language: string;
  additions: number;
  deletions: number;
}

/** 1プロンプト（ターン）あたりの値の要約 */
export interface PerPrompt {
  n: number;
  mean: number;
  median: number;
  /** 標準偏差（母集団） */
  sd: number;
}

/** 機能ごとの、プロンプト・監督時間・行数（研究用。ADR 0010 §5） */
export interface FeaturePrompts {
  /** 新規の指示（やり直し・仕様変更と分類されなかったプロンプト）。分類の記録がなければ null */
  turnsNew: number | null;
  /** 1プロンプトあたりのトークン（入力＋キャッシュ＋出力）。トークンの記録がなければ null */
  tokensPerPrompt: PerPrompt | null;
  /** 1プロンプトあたりの AI への問い合わせ回数の平均 */
  requestsPerPrompt: number | null;
  /** 監督時間：AI の返答が終わってから次のプロンプトまで（SUPERVISE_CAP_SECONDS を超える間は休憩として除く） */
  supervise: PerPrompt | null;
  linesAdded: number | null;
  linesDeleted: number | null;
  /** 言語ごとの行数（多い順） */
  langLines: { language: string; additions: number; deletions: number }[];
  /** AI が動いていた時間。ターンの記録がなければ null */
  ai: FeatureAiTime | null;
  /** 変更したファイルの数（コミットごとの数の合計）。記録がなければ null */
  filesChanged: number | null;
  /** ターンごとの推論トークンの合計（記録のあるターンだけ）。記録がなければ null */
  thinkingTokens: number | null;
  /** コンテキストの圧縮の回数と、うち自動。記録がなければ null */
  compactions: number | null;
  autoCompactions: number | null;
}

/**
 * AI が動いていた時間（秒）：ターンごとの（終わり − 開始 − 許可待ち）の合計。
 * 終わりは Stop の時刻。Stop が来なかった（中断した）ターンは最後の hook の時刻で代え、estimatedTurns に数える。
 * どちらもないターンは数えず unknownTurns に数える。許可待ちの記録がない古いターンは、許可待ちを 0 とする
 */
export interface FeatureAiTime {
  seconds: number;
  permissionWaitSeconds: number;
  estimatedTurns: number;
  unknownTurns: number;
}

/**
 * 論文どおりの ACEM（El-Ramly 2026。ADR 0032）に使う、機能ごとの値。
 * 論文のパイプラインはセッション、タスクは「同じ機能のターンが続いたまとまり（区間）」とみなす
 */
export interface FeaturePaper {
  /** 元の入力トークン（論文の BaseTokens の入力）：1回目の作業のターンの入力から、前の区間から持ち越した文脈を除いたもの */
  baseIn: number;
  /** 却下の数え方（論文の r・n）：元の出力（人の却下による修正でないターン）、却下の回数（修正が続いたまとまり）、修正のターン */
  rejOutputs: number;
  rejEpisodes: number;
  rejRetries: number;
  /**
   * CF の α を求めるための和（版 2026-11-01.2）。区間ごとに x ＝ 順番 ÷ 区間の数、B ＝ 元の入力、T ＝ 入力として、
   * T − B ＝ α × x × B をトークンの量で当てる（大きい区間ほど重く効く。比の平均にすると、元の入力がごく小さい区間が α を引き上げていた）。
   * Σ xB(T−B)・Σ (xB)²・Σ xB・Σ B・区間の数
   */
  cfSxy: number;
  cfSxx: number;
  cfSx: number;
  cfSb: number;
  cfSegments: number;
}

/** 監督時間として数える間の上限。これより長い間は休憩とみなす */
export const SUPERVISE_CAP_SECONDS = 30 * 60;

export function summarize(values: number[]): PerPrompt | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  const mean = sorted.reduce((a, b) => a + b, 0) / n;
  const median = n % 2 === 1 ? (sorted[(n - 1) / 2] as number) : ((sorted[n / 2 - 1] as number) + (sorted[n / 2] as number)) / 2;
  const sd = Math.sqrt(sorted.reduce((a, v) => a + (v - mean) ** 2, 0) / n);
  return { n, mean, median, sd };
}

/** 研究用のターン・コミットの記録から、画面と同じ割り当て（attribution.ts）を出す */
export function attributeRecorded(input: AggregateInput, turns: TurnRow[], stats: CommitStatRow[]): Attribution {
  return attributeWork({
    ...input,
    turns: zeroSkippedTurns(
      turns.flatMap((t) =>
        t.turn_index === undefined || t.started_at === undefined
          ? []
          : [{ sessionId: t.session_id, turnIndex: t.turn_index, startedAt: t.started_at, endedAt: t.ended_at ?? null, tokens: t.tokens_in === null || t.tokens_out === null ? null : turnTotal(t) }],
      ),
    ),
    commitTimes: new Map(stats.flatMap((st) => (st.authored_at === undefined ? [] : [[st.sha, st.authored_at] as const]))),
  });
}

/** ターンの割り当て（ターンの番号がない古い記録は、セッションの機能） */
export function turnAttribution(work: Attribution, t: TurnRow): TurnAttribution {
  const a = t.turn_index === undefined ? undefined : work.turns.get(turnKey(t.session_id, t.turn_index));
  if (a !== undefined) return a;
  const f = work.sessionFeature.get(t.session_id) ?? null;
  return { shares: f === null ? [] : [[f, 1]], featureId: f, method: f === null ? "none" : "session", confidence: null };
}

/**
 * セッションのターンごとのトークンが分かるか。却下の信号があるターンは「1回目の作業」に入れないので、トークンがなくても（応答の前に止めた）
 * 分からないとはしない（版 2026-10-21.1）。あとのターンにトークンがあれば、トークンのないターンは AI を呼ばなかった（0）と分かる
 * （zeroSkippedTurns。版 2026-11-01.1）
 */
function turnsKnown(ts: readonly TurnRow[]): boolean {
  const lastKnownTurn = ts.reduce((m, t) => (t.tokens_in !== null && t.tokens_out !== null ? Math.max(m, t.turn_index ?? -1) : m), -1);
  return ts.length > 0 && ts.every((t) => (t.tokens_in !== null && t.tokens_out !== null) || rejectedTurn(t) || (t.turn_index ?? Infinity) < lastKnownTurn);
}

/** 却下の信号があるターン（中断・完了しなかったツール呼び出し・auto モードの自動拒否・人の却下による修正）。「1回目の作業」に入れない */
const rejectedTurn = (t: TurnRow) => (t.interrupted ?? 0) > 0 || (t.tools_not_completed ?? 0) > 0 || (t.auto_denials ?? 0) > 0 || t.intent === "human_fix";
const turnTotal = (t: TurnRow) => (t.tokens_in ?? 0) + (t.tokens_cache_read ?? 0) + (t.tokens_cache_write ?? 0) + (t.tokens_out ?? 0);

interface ReworkRow {
  session_id: string;
  sha: string;
  origin_sha: string;
  lines: number;
}

export interface FeatureRework {
  /** 機能のコミットが書いた行数（手戻り率の分母） */
  linesWritten: number;
  /** 同じセッションの中での書き直し */
  sameSession: number;
  /** 同じ機能の、別のセッションでの書き直し */
  sameFeature: number;
  /** 別の機能（または一覧にない作業）での書き直し */
  other: number;
}

export interface FeatureActual {
  featureId: string;
  sessions: number;
  activeSeconds: number;
  tokensIn: number;
  tokensOut: number;
  costMicro: number;
  /** 金額が分かっているセッションのプロンプトの数（1回あたりのコストを出すのに使う） */
  costTurns: number;
  baseTokensIn: number;
  baseTokensOut: number;
  baseKnown: boolean;
  mainModel: string | null;
  firstActivityAt: string | null;
  lastActivityAt: string | null;
  /** 手戻りの記録がまだない機能は null */
  rework: FeatureRework | null;
  checks: FeatureChecks;
  prompts: FeaturePrompts;
  paper: FeaturePaper;
}

/**
 * 純粋な計算：機能ごとの手戻り。
 * 同じコミットが複数のセッションに含まれるとき（resume・fork など）は、最初に始まったセッションの分だけを使う
 */
export function featureRework(
  input: Pick<AggregateInput, "features" | "sessions" | "sessionCommits" | "commitLinks">,
  featureOf: Map<string, string | null>,
  stats: CommitStatRow[],
  rework: ReworkRow[],
): Map<string, FeatureRework> {
  const known = new Set(input.features.map((f) => f.id));
  const startedAt = new Map(input.sessions.map((s) => [s.id, s.startedAt]));
  const earlier = (a: string, b: string) => (startedAt.get(a) ?? "9999") < (startedAt.get(b) ?? "9999");

  // コミットを含む最初のセッション
  const sessionOf = new Map<string, string>();
  for (const c of [...input.sessionCommits, ...stats.map((s) => ({ sessionId: s.session_id, sha: s.sha }))]) {
    const cur = sessionOf.get(c.sha);
    if (cur === undefined || earlier(c.sessionId, cur)) sessionOf.set(c.sha, c.sessionId);
  }
  const commitLink = new Map(input.commitLinks.map((c) => [c.sha, c.featureId]));
  const featureOfCommit = (sha: string): string | null => {
    const linked = commitLink.get(sha);
    const session = sessionOf.get(sha);
    const f = linked !== undefined ? linked : session === undefined ? null : (featureOf.get(session) ?? null);
    return f !== null && known.has(f) ? f : null;
  };

  const out = new Map<string, FeatureRework>();
  const get = (f: string) => {
    const r = out.get(f) ?? { linesWritten: 0, sameSession: 0, sameFeature: 0, other: 0 };
    out.set(f, r);
    return r;
  };
  for (const st of stats) {
    if (sessionOf.get(st.sha) !== st.session_id) continue;
    const f = featureOfCommit(st.sha);
    if (f !== null) get(f).linesWritten += st.lines_added;
  }
  for (const r of rework) {
    if (sessionOf.get(r.sha) !== r.session_id) continue;
    const origin = featureOfCommit(r.origin_sha);
    if (origin === null) continue;
    const a = get(origin);
    if (sessionOf.get(r.origin_sha) === r.session_id) a.sameSession += r.lines;
    else if (featureOfCommit(r.sha) === origin) a.sameFeature += r.lines;
    else a.other += r.lines;
  }
  return out;
}

/**
 * 純粋な計算：使用量・ターンから機能ごとの実績を出す。
 * プロンプトはターン単位で機能に割り当てる（attribution.ts）。1つのセッションで複数の機能を作ったときは、
 * セッションの使用量・金額・作業時間を、ターンのトークンの割合で機能に分ける（版 2026-10-08.3）
 */
export function featureActuals(
  input: AggregateInput,
  usage: UsageRow[],
  turns: TurnRow[],
  stats: CommitStatRow[] = [],
  rework: ReworkRow[] = [],
  git: GitSignals = NO_GIT,
  langs: LangRow[] = [],
): FeatureActual[] {
  const work = attributeRecorded(input, turns, stats);
  const featureOf = work.sessionFeature;
  const reworkByFeature = featureRework(input, featureOf, stats, rework);
  const turnFeature = new Map(turns.map((t) => [t, turnAttribution(work, t)]));
  const usageBySession = new Map<string, UsageRow[]>();
  for (const u of usage) usageBySession.set(u.session_id, [...(usageBySession.get(u.session_id) ?? []), u]);
  const turnsBySession = new Map<string, TurnRow[]>();
  for (const t of turns) turnsBySession.set(t.session_id, [...(turnsBySession.get(t.session_id) ?? []), t]);

  type Acc = FeatureActual & { modelOut: Map<string, number>; turnTokens: number[]; turnRequests: number[]; superviseSec: number[]; newKnown: boolean };
  const out = new Map<string, Acc>();
  for (const f of input.features) {
    out.set(f.id, {
      featureId: f.id,
      sessions: 0,
      activeSeconds: 0,
      tokensIn: 0,
      tokensOut: 0,
      costMicro: 0,
      costTurns: 0,
      baseTokensIn: 0,
      baseTokensOut: 0,
      baseKnown: true,
      paper: { baseIn: 0, rejOutputs: 0, rejEpisodes: 0, rejRetries: 0, cfSxy: 0, cfSxx: 0, cfSx: 0, cfSb: 0, cfSegments: 0 },
      mainModel: null,
      firstActivityAt: null,
      lastActivityAt: null,
      rework: reworkByFeature.get(f.id) ?? null,
      checks: { turns: 0, turnsHumanFix: null, turnsSpecChange: null, selfCorrections: null, gitChangesRequested: 0, gitCiFailures: 0, gitReverts: 0, specUpdates: 0 },
      prompts: { turnsNew: null, tokensPerPrompt: null, requestsPerPrompt: null, supervise: null, linesAdded: null, linesDeleted: null, langLines: [], ai: null, filesChanged: null, thinkingTokens: null, compactions: null, autoCompactions: null },
      modelOut: new Map(),
      turnTokens: [],
      turnRequests: [],
      superviseSec: [],
      newKnown: false,
    });
  }
  for (const s of input.sessions) {
    const ts = [...(turnsBySession.get(s.id) ?? [])].sort((a, b) => (a.turn_index ?? 0) - (b.turn_index ?? 0));
    const known = turnsKnown(ts);
    // セッションの使用量を、機能ごとの割合で分ける（attribution.ts。ターンのトークンが分からなければターンの数の割合）
    const weights = (work.sessionShares.get(s.id) ?? []).filter(([f]) => out.has(f));

    let sessIn = 0;
    let sessOut = 0;
    const sessModelOut = new Map<string, number>();
    for (const u of usageBySession.get(s.id) ?? []) {
      sessIn += u.tokens_in + u.tokens_cache_read + u.tokens_cache_write_5m + u.tokens_cache_write_1h;
      sessOut += u.tokens_out;
      sessModelOut.set(u.model_id, (sessModelOut.get(u.model_id) ?? 0) + u.tokens_out);
    }
    for (const [fid, w] of weights) {
      const a = out.get(fid) as Acc;
      a.sessions += 1;
      a.activeSeconds += Math.round(s.activeSeconds * w);
      a.costMicro += Math.round((s.costMicro ?? 0) * w);
      a.tokensIn += Math.round(sessIn * w);
      a.tokensOut += Math.round(sessOut * w);
      for (const [m, v] of sessModelOut) a.modelOut.set(m, (a.modelOut.get(m) ?? 0) + v * w);
      const fts = ts.filter((t) => turnFeature.get(t)?.shares.some(([f]) => f === fid) === true && t.started_at !== undefined).map((t) => t.started_at as string);
      const first = fts.length > 0 ? fts.reduce((m, t) => (t < m ? t : m)) : s.startedAt;
      const last = fts.length > 0 ? fts.reduce((m, t) => (t > m ? t : m)) : s.startedAt;
      if (a.firstActivityAt === null || first < a.firstActivityAt) a.firstActivityAt = first;
      if (a.lastActivityAt === null || last > a.lastActivityAt) a.lastActivityAt = last;
      if (!known) {
        // ターンごとのトークンがない（古い CLI）：全体を1回目の作業とみなし、印を付ける。
        // 読み取れていて使用量が0のセッションは、足すトークンがないので印を付けない（版 2026-10-21.1）
        if (s.costMicro === null || sessIn + sessOut > 0) a.baseKnown = false;
        a.baseTokensIn += Math.round(sessIn * w);
        a.baseTokensOut += Math.round(sessOut * w);
      }
    }

    // ここから下はターンごと。ターンの一番大きい割合の機能に数える
    ts.forEach((t, i) => {
      const fid = turnFeature.get(t)?.featureId ?? null;
      const a = fid === null ? undefined : out.get(fid);
      if (a === undefined) return;
      const c = a.checks;
      c.turns += 1;
      if (s.costMicro !== null) a.costTurns += 1;
      // 候補かどうかの記録がある（版4以降の CLI）ターンだけで数える
      if (t.prompt_check != null) {
        c.turnsHumanFix = (c.turnsHumanFix ?? 0) + (t.intent === "human_fix" ? 1 : 0);
        c.turnsSpecChange = (c.turnsSpecChange ?? 0) + (t.intent === "spec_change" ? 1 : 0);
        a.newKnown = true;
        a.prompts.turnsNew = (a.prompts.turnsNew ?? 0) + (t.intent === "human_fix" || t.intent === "spec_change" ? 0 : 1);
      }
      if (t.self_corrections != null) c.selfCorrections = (c.selfCorrections ?? 0) + t.self_corrections;
      if (t.requests != null) a.turnRequests.push(t.requests);
      if (t.thinking_tokens != null) a.prompts.thinkingTokens = (a.prompts.thinkingTokens ?? 0) + t.thinking_tokens;
      if (t.compactions != null) a.prompts.compactions = (a.prompts.compactions ?? 0) + t.compactions;
      if (t.auto_compactions != null) a.prompts.autoCompactions = (a.prompts.autoCompactions ?? 0) + t.auto_compactions;
      // AI が動いていた時間：開始から終わり（なければ最後の hook）まで、許可待ちを除く
      if (t.started_at !== undefined) {
        const ai = a.prompts.ai ?? { seconds: 0, permissionWaitSeconds: 0, estimatedTurns: 0, unknownTurns: 0 };
        const end = t.ended_at ?? t.last_event_at ?? null;
        if (end === null) ai.unknownTurns += 1;
        else {
          const wait = Math.max(0, t.permission_wait_seconds ?? 0);
          const span = (Date.parse(end) - Date.parse(t.started_at)) / 1000;
          if (Number.isFinite(span) && span >= 0) {
            ai.seconds += Math.round(Math.max(0, span - wait));
            ai.permissionWaitSeconds += Math.min(wait, Math.round(span));
            if (t.ended_at == null) ai.estimatedTurns += 1;
          } else ai.unknownTurns += 1;
        }
        a.prompts.ai = ai;
      }
      // 監督時間：このターンの返答が終わってから、次のプロンプトまで
      const next = ts[i + 1];
      if (t.ended_at != null && next?.started_at !== undefined) {
        const gap = (Date.parse(next.started_at) - Date.parse(t.ended_at)) / 1000;
        if (Number.isFinite(gap) && gap >= 0 && gap <= SUPERVISE_CAP_SECONDS) a.superviseSec.push(gap);
      }
      if (!known || t.tokens_in === null || t.tokens_out === null) return;
      a.turnTokens.push(turnTotal(t));
      if (rejectedTurn(t)) return;
      // 1回目の作業のトークンは、全体（セッションの使用量 × 機能の割合）と同じく、ターンの機能の割合で分ける（版 2026-11-01.1）。
      // 一番大きい割合の機能にまとめると、複数の機能に分けたターンの分だけ、1回目の作業が全体を上回っていた
      const turnIn = (t.tokens_in ?? 0) + (t.tokens_cache_read ?? 0) + (t.tokens_cache_write ?? 0);
      for (const [f, x] of turnFeature.get(t)?.shares ?? []) {
        const b = out.get(f);
        if (b === undefined) continue;
        b.baseTokensIn += Math.round(turnIn * x);
        b.baseTokensOut += Math.round((t.tokens_out ?? 0) * x);
      }
    });
  }
  addPaperSignals(turnsBySession, turnFeature, out);
  addGitSignals(input, featureOf, out, git);
  addLines(input, featureOf, out, stats, langs);
  return [...out.values()].map(({ modelOut, turnTokens, turnRequests, superviseSec, newKnown, ...a }) => ({
    ...a,
    prompts: {
      ...a.prompts,
      turnsNew: newKnown ? a.prompts.turnsNew : null,
      tokensPerPrompt: summarize(turnTokens),
      requestsPerPrompt: turnRequests.length === 0 ? null : turnRequests.reduce((x, y) => x + y, 0) / turnRequests.length,
      supervise: summarize(superviseSec),
    },
    mainModel: [...modelOut.entries()].sort((x, y) => y[1] - x[1])[0]?.[0] ?? null,
  }));
}

/**
 * 論文どおりの ACEM の値を、機能ごとに足す（ADR 0032。純粋な計算）。
 * - 区間：セッションの中で、一番大きい割合の機能が同じターンが続いたまとまり。機能が分からないターンは区間を切るが、区間にはしない
 * - 持ち越した文脈：区間の直前のターンの文脈の最大の大きさ × そのターンの問い合わせ回数（キャッシュの読み込みを上限）。
 *   区間の中で増えた文脈は、そのタスク自身の分として元の入力に入れる
 * - 元の入力は、1回目の作業のターンの分をターンの機能の割合で分ける（1回目の作業のトークンと同じ）
 * - トークンが分からないセッションは使わない
 */
function addPaperSignals(turnsBySession: Map<string, TurnRow[]>, turnFeature: Map<TurnRow, TurnAttribution>, out: Map<string, { paper: FeaturePaper }>): void {
  for (const raw of turnsBySession.values()) {
    const ts = [...raw].sort((a, b) => (a.turn_index ?? 0) - (b.turn_index ?? 0));
    if (!turnsKnown(ts)) continue;
    const input = (t: TurnRow) => (t.tokens_in ?? 0) + (t.tokens_cache_read ?? 0) + (t.tokens_cache_write ?? 0);
    // 区間に分ける
    const segments: { featureId: string; turns: TurnRow[]; carried: number }[] = [];
    let prevContext = 0;
    let current: (typeof segments)[number] | null = null;
    for (const t of ts) {
      const f = turnFeature.get(t)?.featureId ?? null;
      if (f === null || !out.has(f)) current = null;
      else if (current === null || current.featureId !== f) {
        current = { featureId: f, turns: [], carried: prevContext };
        segments.push(current);
      }
      current?.turns.push(t);
      if (t.max_context_tokens != null) prevContext = t.max_context_tokens;
    }
    segments.forEach((seg, i) => {
      let total = 0;
      let intrinsic = 0;
      for (const t of seg.turns) {
        const carried = Math.min(seg.carried * (t.requests ?? 0), t.tokens_cache_read ?? 0);
        const own = Math.max(0, input(t) - carried);
        total += input(t);
        intrinsic += own;
        if (t.tokens_in === null || t.tokens_out === null || rejectedTurn(t)) continue;
        for (const [f, x] of turnFeature.get(t)?.shares ?? []) {
          const p = out.get(f)?.paper;
          if (p !== undefined) p.baseIn += Math.round(own * x);
        }
      }
      const p = (out.get(seg.featureId) as { paper: FeaturePaper }).paper;
      if (intrinsic > 0) {
        const x = (i + 1) / segments.length;
        p.cfSxy += x * intrinsic * (total - intrinsic);
        p.cfSxx += (x * intrinsic) ** 2;
        p.cfSx += x * intrinsic;
        p.cfSb += intrinsic;
        p.cfSegments += 1;
      }
      // 却下：分類の記録があるターンだけ。人の却下による修正が続いたまとまりを1回の却下、そのターンの数を再試行の回数とする
      let inRun = false;
      for (const t of seg.turns) {
        if (t.prompt_check == null) continue;
        if (t.intent === "human_fix") {
          if (!inRun) p.rejEpisodes += 1;
          p.rejRetries += 1;
          inRun = true;
        } else {
          p.rejOutputs += 1;
          inRun = false;
        }
      }
    });
  }
}

/**
 * 機能ごとの行数（記録だけ。予測には使わない）。コミットの機能は、コミットの対応づけ → そのコミットを含むセッションの機能、の順。
 * 同じコミットが複数のセッションにあるときは1回だけ数える
 */
function addLines(
  input: AggregateInput,
  featureOf: Map<string, string | null>,
  out: Map<string, FeatureActual>,
  stats: CommitStatRow[],
  langs: LangRow[],
): void {
  const commitLink = new Map(input.commitLinks.map((c) => [c.sha, c.featureId]));
  const featureOfCommit = (st: { sha: string; session_id: string }) => {
    const linked = commitLink.get(st.sha);
    const f = linked !== undefined ? linked : (featureOf.get(st.session_id) ?? null);
    return f !== null && out.has(f) ? f : null;
  };
  const seen = new Set<string>();
  for (const st of stats) {
    if (seen.has(st.sha)) continue;
    seen.add(st.sha);
    const f = featureOfCommit(st);
    if (f === null) continue;
    const p = (out.get(f) as FeatureActual).prompts;
    p.linesAdded = (p.linesAdded ?? 0) + st.lines_added;
    p.linesDeleted = (p.linesDeleted ?? 0) + (st.lines_deleted ?? 0);
    if (st.files_changed != null) p.filesChanged = (p.filesChanged ?? 0) + st.files_changed;
  }
  const seenLang = new Set<string>();
  const byFeature = new Map<string, Map<string, { language: string; additions: number; deletions: number }>>();
  for (const l of langs) {
    const key = `${l.sha}:${l.language}`;
    if (seenLang.has(key)) continue;
    seenLang.add(key);
    const f = featureOfCommit(l);
    if (f === null) continue;
    const m = byFeature.get(f) ?? new Map();
    const row = m.get(l.language) ?? { language: l.language, additions: 0, deletions: 0 };
    row.additions += l.additions;
    row.deletions += l.deletions;
    m.set(l.language, row);
    byFeature.set(f, m);
  }
  for (const [f, m] of byFeature) {
    (out.get(f) as FeatureActual).prompts.langLines = [...m.values()].sort((a, b) => b.additions + b.deletions - (a.additions + a.deletions) || a.language.localeCompare(b.language));
  }
}

/** 機能の PR（Issue・PR の対応づけ、またはセッションの PR）とコミットに付いた Git の信号を数える */
function addGitSignals(
  input: AggregateInput,
  featureOf: Map<string, string | null>,
  out: Map<string, FeatureActual>,
  git: GitSignals,
): void {
  const prsOf = new Map<string, Set<number>>();
  const shasOf = new Map<string, Set<string>>();
  const add = <T>(m: Map<string, Set<T>>, f: string | null | undefined, v: T) => {
    if (f == null || !out.has(f)) return;
    const set = m.get(f) ?? new Set<T>();
    set.add(v);
    m.set(f, set);
  };
  for (const t of input.taskLinks) if (t.kind === "pr") add(prsOf, t.featureId, t.number);
  for (const s of input.sessions) if (s.prNumber !== null) add(prsOf, featureOf.get(s.id), s.prNumber);
  for (const c of input.sessionCommits) add(shasOf, featureOf.get(c.sessionId), c.sha);
  for (const c of input.commitLinks) add(shasOf, c.featureId, c.sha);

  for (const [fid, a] of out) {
    const prs = prsOf.get(fid) ?? new Set<number>();
    const shas = shasOf.get(fid) ?? new Set<string>();
    a.checks.gitChangesRequested = git.reviews.filter((r) => r.state === "changes_requested" && prs.has(r.pr_number)).length;
    a.checks.gitCiFailures = git.checks.filter(
      (k) => k.conclusion !== null && CI_FAILED.has(k.conclusion) && ((k.pr_number !== null && prs.has(k.pr_number)) || shas.has(k.head_sha)),
    ).length;
    a.checks.gitReverts = git.prs.filter((p) => p.reverted_at !== null && prs.has(p.number)).length;
    const from = a.firstActivityAt;
    const to = a.lastActivityAt;
    a.checks.specUpdates = from === null || to === null ? 0 : git.wbsVersions.filter((v) => v.created_at > from && v.created_at <= to).length;
  }
}

export async function recordFeatureActuals(db: D1Database, input: AggregateInput, now: string): Promise<void> {
  if (input.features.length === 0) return;
  const projectId = input.project.id;
  const [usage, turns, stats, rework, reviews, checks, prs, wbsVersions, langs] = await Promise.all([
    all<UsageRow>(
      db,
      `SELECT u.session_id, u.model_id, u.tokens_in, u.tokens_out, u.tokens_cache_read, u.tokens_cache_write_5m, u.tokens_cache_write_1h, u.cost_microusd
         FROM session_usage u JOIN sessions s ON s.id = u.session_id WHERE s.project_id = ?`,
      projectId,
    ),
    all<TurnRow>(
      db,
      `SELECT t.session_id, t.turn_index, t.started_at, t.ended_at, t.requests, t.interrupted, t.tools_not_completed, t.auto_denials, t.tokens_in, t.tokens_out, t.tokens_cache_read, t.tokens_cache_write,
              t.self_corrections, t.prompt_check, t.permission_wait_seconds, t.last_event_at, t.thinking_tokens, t.compactions, t.auto_compactions, t.max_context_tokens, i.intent
         FROM session_turns t JOIN sessions s ON s.id = t.session_id
         LEFT JOIN turn_intents i ON i.session_id = t.session_id AND i.turn_index = t.turn_index
        WHERE s.project_id = ?`,
      projectId,
    ),
    all<CommitStatRow>(
      db,
      "SELECT c.session_id, c.sha, c.lines_added, c.lines_deleted, c.authored_at, c.files_changed FROM commit_stats c JOIN sessions s ON s.id = c.session_id WHERE s.project_id = ? ORDER BY s.started_at",
      projectId,
    ),
    all<ReworkRow>(
      db,
      "SELECT r.session_id, r.sha, r.origin_sha, r.lines FROM commit_rework r JOIN sessions s ON s.id = r.session_id WHERE s.project_id = ?",
      projectId,
    ),
    all<GitSignals["reviews"][number]>(db, "SELECT pr_number, state FROM pr_reviews WHERE project_id = ?", projectId),
    all<GitSignals["checks"][number]>(db, "SELECT pr_number, head_sha, conclusion FROM pr_checks WHERE project_id = ?", projectId),
    all<GitSignals["prs"][number]>(db, "SELECT number, reverted_at FROM pull_requests WHERE project_id = ?", projectId),
    all<GitSignals["wbsVersions"][number]>(db, "SELECT created_at FROM wbs_versions WHERE project_id = ?", projectId),
    all<LangRow>(
      db,
      "SELECT l.session_id, l.sha, l.language, l.additions, l.deletions FROM commit_lang_lines l JOIN sessions s ON s.id = l.session_id WHERE s.project_id = ? ORDER BY s.started_at",
      projectId,
    ),
  ]);
  const rows = featureActuals(input, usage, turns, stats, rework, { reviews, checks, prs, wbsVersions }, langs);
  await db.batch(
    rows.map((a) =>
      db
        .prepare(
          `INSERT OR REPLACE INTO feature_actuals (feature_id, project_id, sessions, active_seconds, tokens_in, tokens_out, cost_micro,
             base_tokens_in, base_tokens_out, base_known, main_model, first_activity_at, last_activity_at, updated_at,
             lines_written, rework_same_session, rework_same_feature, rework_other,
             turns, turns_human_fix, turns_spec_change, self_corrections, git_changes_requested, git_ci_failures, git_reverts, spec_updates,
             turns_new, turn_tokens_mean, turn_tokens_median, turn_tokens_sd, turn_requests_mean,
             supervise_count, supervise_seconds, supervise_median, supervise_sd, lines_added, lines_deleted, lang_lines,
             ai_seconds, ai_permission_wait_seconds, ai_turns_estimated, ai_turns_unknown, files_changed, thinking_tokens, compactions, auto_compactions, cost_turns,
             paper_base_in, rej_outputs, rej_episodes, rej_retries, cf_sxy, cf_sxx, cf_sx, cf_sb, cf_segments)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          a.featureId,
          projectId,
          a.sessions,
          a.activeSeconds,
          a.tokensIn,
          a.tokensOut,
          a.costMicro,
          a.baseTokensIn,
          a.baseTokensOut,
          a.baseKnown ? 1 : 0,
          a.mainModel,
          a.firstActivityAt,
          a.lastActivityAt,
          now,
          a.rework?.linesWritten ?? null,
          a.rework?.sameSession ?? null,
          a.rework?.sameFeature ?? null,
          a.rework?.other ?? null,
          a.checks.turns,
          a.checks.turnsHumanFix,
          a.checks.turnsSpecChange,
          a.checks.selfCorrections,
          a.checks.gitChangesRequested,
          a.checks.gitCiFailures,
          a.checks.gitReverts,
          a.checks.specUpdates,
          a.prompts.turnsNew,
          a.prompts.tokensPerPrompt?.mean ?? null,
          a.prompts.tokensPerPrompt?.median ?? null,
          a.prompts.tokensPerPrompt?.sd ?? null,
          a.prompts.requestsPerPrompt,
          a.prompts.supervise?.n ?? null,
          a.prompts.supervise === null ? null : a.prompts.supervise.mean * a.prompts.supervise.n,
          a.prompts.supervise?.median ?? null,
          a.prompts.supervise?.sd ?? null,
          a.prompts.linesAdded,
          a.prompts.linesDeleted,
          a.prompts.langLines.length === 0 ? null : JSON.stringify(a.prompts.langLines),
          a.prompts.ai?.seconds ?? null,
          a.prompts.ai?.permissionWaitSeconds ?? null,
          a.prompts.ai?.estimatedTurns ?? null,
          a.prompts.ai?.unknownTurns ?? null,
          a.prompts.filesChanged,
          a.prompts.thinkingTokens,
          a.prompts.compactions,
          a.prompts.autoCompactions,
          a.costTurns,
          a.paper.baseIn,
          a.paper.rejOutputs,
          a.paper.rejEpisodes,
          a.paper.rejRetries,
          a.paper.cfSxy,
          a.paper.cfSxx,
          a.paper.cfSx,
          a.paper.cfSb,
          a.paper.cfSegments,
        ),
    ),
  );
  // プロンプトごとの機能・種別（研究用。状態の履歴のあとに呼ぶ：完了後の手戻りかを、履歴の最初の完了から決める）
  await recordTurnFeatures(db, projectId, input, turns, stats, now);
  await recordFeatureCoverage(db, projectId, now);
  await markStartedBeforeEstimate(db, projectId);
}

/**
 * 着手前の見積もりとして検証から外す機能に印をつける（wbs_features.started_at_estimate。gamma.ts の評価で使う）。
 * 最初の着手前の見積もりより前に、その機能の作業の跡がある：機能の作業（セッション）、機能に対応づいたコミット、機能に対応づいた PR が開かれた。
 * 一度つけた印は外さない
 */
export async function markStartedBeforeEstimate(db: D1Database, projectId: string): Promise<void> {
  await db
    .prepare(
      `UPDATE wbs_features SET started_at_estimate = 1
        WHERE project_id = ? AND started_at_estimate = 0
          AND EXISTS (SELECT 1 FROM feature_estimates e WHERE e.feature_id = wbs_features.id AND e.before_start = 1)
          AND (
            EXISTS (SELECT 1 FROM feature_actuals a WHERE a.feature_id = wbs_features.id AND a.first_activity_at IS NOT NULL
                     AND a.first_activity_at < (SELECT MIN(e.estimated_at) FROM feature_estimates e WHERE e.feature_id = wbs_features.id AND e.before_start = 1))
            OR EXISTS (SELECT 1 FROM commit_feature_links c WHERE c.project_id = wbs_features.project_id AND c.feature_id = wbs_features.id AND c.committed_at IS NOT NULL
                     AND c.committed_at < (SELECT MIN(e.estimated_at) FROM feature_estimates e WHERE e.feature_id = wbs_features.id AND e.before_start = 1))
            OR EXISTS (SELECT 1 FROM task_feature_links t JOIN pull_requests pr ON pr.project_id = t.project_id AND pr.number = t.number
                        WHERE t.kind = 'pr' AND t.project_id = wbs_features.project_id AND t.feature_id = wbs_features.id
                          AND pr.opened_at < (SELECT MIN(e.estimated_at) FROM feature_estimates e WHERE e.feature_id = wbs_features.id AND e.before_start = 1))
          )`,
    )
    .bind(projectId)
    .run();
}
