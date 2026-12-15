/**
 * 作業（プロンプト）を機能に割り当てる（ADR 0019 §4、ADR 0030）。画面（aggregate.ts）と研究用の実績（actuals.ts）で同じものを使う。
 * DB や GitHub には触れない純粋な関数。
 *
 * プロンプト（ターン）ごとに、次の順で機能を決める。
 * 1. エージェントの申告：declare_task で作業中にした機能。complete_task でその機能の作業は終わる（終わったあとは申告なしとみなす）。
 *    1つのターンで複数の機能を申告したときは、申告の時刻で区切った時間の割合で分ける
 * 2. そのターンが始まったあとで、同じセッションで最初にしたコミットの機能（そのコミットに向けた作業とみなす）。
 *    コミットがいくつもの機能をまたぐときは、機能ごとの行数の割合で分ける（commitShares）
 * 3. 最初の申告より前のターンなら、最初に申告した機能
 * 4. セッションの機能（セッションのコミットで一番多い機能 → ブランチ → Issue・PR）。
 *    ただし、セッションの最後のコミットから DETACH_AFTER_MS 以上たって始まったターンは入れない（ADR 0030 §4。
 *    翌日に同じセッションでした質問・調査・ほかの話が、一番多い機能に入らないように）
 * どれでもなければ「一覧にない作業」。
 * セッションの金額・時間は、ターンのトークンの割合（分からなければターンの数の割合）で機能に分ける。機能が分からないターンの分は一覧にない作業。
 */
import type { AggregateInput, CommitLinkInput, MarkInput } from "./aggregate.ts";

export interface TurnInput {
  sessionId: string;
  turnIndex: number;
  startedAt: string;
  /** 返答が終わった時刻。分からなければ null（古いテストでは省略） */
  endedAt?: string | null;
  /** 入力・キャッシュ・出力の合計。分からなければ null */
  tokens: number | null;
}

/**
 * AI を呼ばなかったターン（ローカルのコマンドなど）のトークンを 0 にする。
 * CLI は、会話の記録にそのターンの時間の応答がなければトークンを null で送る。同じセッションのあとのターンにトークンがあれば、
 * 記録はそこまで読めているので、応答がなかった（0）と分かる。最後のほうの null は、まだ読めていないかもしれないので残す
 */
export function zeroSkippedTurns<T extends { sessionId: string; turnIndex: number; tokens: number | null }>(turns: readonly T[]): T[] {
  const lastKnown = new Map<string, number>();
  for (const t of turns) if (t.tokens !== null && t.turnIndex > (lastKnown.get(t.sessionId) ?? -1)) lastKnown.set(t.sessionId, t.turnIndex);
  return turns.map((t) => (t.tokens === null && t.turnIndex < (lastKnown.get(t.sessionId) ?? -1) ? { ...t, tokens: 0 } : t));
}

export type Shares = [featureId: string, weight: number][];

export interface TurnAttribution {
  /** 機能ごとの割合（合計 1）。空なら一覧にない作業 */
  shares: Shares;
  /** 一番大きい割合の機能（なければ null） */
  featureId: string | null;
  /** mark：エージェントの申告 ／ commit：そのあとのコミット ／ session：セッションの機能 ／ none：分からない */
  method: "mark" | "commit" | "session" | "none";
  /** 申告は 1、コミットはコミットの対応づけの確からしさ。分からなければ null */
  confidence: number | null;
}

export interface Attribution {
  /** キーは turnKey(sessionId, turnIndex) */
  turns: Map<string, TurnAttribution>;
  /** セッションの機能ごとの割合（合計が 1 に満たない分は一覧にない作業） */
  sessionShares: Map<string, Shares>;
  /** セッションの一番大きい割合の機能 */
  sessionFeature: Map<string, string | null>;
  /** セッション・機能ごとの、その機能に割り当てた最初のターンの時刻（キーは turnKey(sessionId, featureId) の形） */
  firstTurnAt: Map<string, string>;
}

export type AttributionInput = Pick<
  AggregateInput,
  "features" | "sessions" | "sessionCommits" | "commitLinks" | "branchLinks" | "taskLinks" | "marks"
> & {
  turns?: TurnInput[];
  /** コミットの時刻（CLI の記録）。なければ commitLinks の committedAt を使う */
  commitTimes?: Map<string, string>;
};

/** セッションの最後のコミットから、これ以上たって始まったターンはセッションの機能に寄せない（ADR 0030 §4） */
export const DETACH_AFTER_MS = 12 * 3_600_000;

export function turnKey(sessionId: string, turnIndex: number | string): string {
  return `${sessionId}\u0000${turnIndex}`;
}

function top(shares: Shares): string | null {
  return [...shares].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? null;
}

function normalize(weights: Map<string, number>): Shares {
  const total = [...weights.values()].reduce((a, b) => a + b, 0);
  return total > 0 ? [...weights.entries()].filter(([, w]) => w > 0).map(([f, w]) => [f, w / total]) : [];
}

/**
 * 申告からターンごとの機能の割合を出す。申告がない・作業中の機能がないターンは入れない。
 * marks は1つのセッションの分で、ターン・時刻の順に並んでいること
 */
export function markShares(marks: readonly MarkInput[], turns: readonly TurnInput[]): Map<number, Shares> {
  const out = new Map<number, Shares>();
  let current: string | null = null;
  let mi = 0;
  const sorted = [...turns].sort((a, b) => a.turnIndex - b.turnIndex);
  for (const [ti, t] of sorted.entries()) {
    // このターンより前の申告で、作業中の機能を進める
    while (mi < marks.length && (marks[mi] as MarkInput).turnIndex < t.turnIndex) current = step(current, marks[mi++] as MarkInput);
    const here: MarkInput[] = [];
    while (mi < marks.length && (marks[mi] as MarkInput).turnIndex === t.turnIndex) here.push(marks[mi++] as MarkInput);
    const declared = here.filter((m) => m.kind === "declare").map((m) => m.featureId as string);
    if (here.length === 0 || declared.length === 0) {
      if (current !== null) out.set(t.turnIndex, [[current, 1]]);
      current = here.reduce(step, current);
      continue;
    }
    // ターンを申告の時刻で区切り、区間ごとの時間を機能に数える。区間の機能は、作業中の機能をこのターンで完了にするならその機能、
    // そうでなければ次に申告する機能（申告は作業を始めてから呼ばれやすいため）、どちらもなければ直前の機能。
    // ターンの終わりが分からなければ、次のターンの始まりまでとする
    const start = Date.parse(t.startedAt);
    const endAt = t.endedAt ?? sorted[ti + 1]?.startedAt;
    const end = endAt == null ? Number.NaN : Date.parse(endAt);
    const bounds = [start, ...here.map((m) => Date.parse(m.at)), end];
    const weights = new Map<string, number>();
    let owner = current;
    let last: string | null = current;
    for (let i = 0; i <= here.length; i++) {
      const rest = here.slice(i);
      const next = rest.find((m) => m.kind === "declare")?.featureId ?? null;
      const finishing = owner !== null && rest.some((m) => m.kind === "complete" && m.featureId === owner);
      const who = finishing ? owner : (next ?? owner ?? last);
      const span = (bounds[i + 1] as number) - (bounds[i] as number);
      if (who !== null) weights.set(who, (weights.get(who) ?? 0) + (Number.isFinite(span) && span > 0 ? span : 0));
      if (who !== null) last = who;
      const m = here[i];
      if (m !== undefined) owner = step(owner, m);
    }
    current = owner;
    const shares = normalize(weights);
    // 時刻が分からないときは、申告した機能で等分する
    out.set(t.turnIndex, shares.length > 0 ? shares : [...new Set(declared)].map((f, _, all) => [f, 1 / all.length]));
  }
  return out;
}

function step(current: string | null, m: MarkInput): string | null {
  if (m.kind === "declare") return m.featureId;
  return m.featureId === current ? null : current;
}

/**
 * コミットの機能ごとの割合（ADR 0030 §2）。ファイルごとの判定があれば機能ごとの行数の割合。
 * どの機能にも当てはまらないファイル（共通の土台など）の行は、そのコミットの機能に割合で配る。
 * どの機能のファイルもなければ、コミット全体で選んだ機能（それもなければ空＝一覧にない作業）
 */
export function commitShares(link: CommitLinkInput, known: ReadonlySet<string>): Shares {
  const weights = new Map<string, number>();
  for (const l of link.lines ?? []) if (l.featureId !== null && known.has(l.featureId)) weights.set(l.featureId, (weights.get(l.featureId) ?? 0) + l.lines);
  const shares = normalize(weights);
  if (shares.length > 0) return shares;
  return link.featureId !== null && known.has(link.featureId) ? [[link.featureId, 1]] : [];
}

export function attributeWork(input: AttributionInput): Attribution {
  const known = new Set(input.features.map((f) => f.id));
  const linkOf = new Map(input.commitLinks.map((c) => [c.sha, c]));
  const commitAt = new Map(input.commitLinks.flatMap((c) => (c.committedAt === null ? [] : [[c.sha, c.committedAt] as const])));
  for (const [sha, at] of input.commitTimes ?? []) commitAt.set(sha, at);
  const branchFeature = new Map(input.branchLinks.map((b) => [b.branch, b.featureId]));
  const taskFeature = new Map(input.taskLinks.map((t) => [`${t.kind}${t.number}`, t.featureId]));

  const commitsBySession = new Map<string, string[]>();
  for (const c of input.sessionCommits) commitsBySession.set(c.sessionId, [...(commitsBySession.get(c.sessionId) ?? []), c.sha]);
  const marksBySession = new Map<string, MarkInput[]>();
  for (const m of input.marks ?? []) {
    if (m.featureId === null || !known.has(m.featureId)) continue;
    marksBySession.set(m.sessionId, [...(marksBySession.get(m.sessionId) ?? []), m]);
  }
  for (const list of marksBySession.values()) list.sort((a, b) => a.turnIndex - b.turnIndex || a.at.localeCompare(b.at));
  const turnsBySession = new Map<string, TurnInput[]>();
  for (const t of input.turns ?? []) turnsBySession.set(t.sessionId, [...(turnsBySession.get(t.sessionId) ?? []), t]);

  const turns = new Map<string, TurnAttribution>();
  const sessionShares = new Map<string, Shares>();
  const sessionFeature = new Map<string, string | null>();
  const firstTurnAt = new Map<string, string>();
  for (const s of input.sessions) {
    // セッションの機能：コミットの機能で一番多いもの（コミットの割合の合計） → ブランチ → Issue・PR
    const counts = new Map<string, number>();
    for (const sha of commitsBySession.get(s.id) ?? []) {
      const link = linkOf.get(sha);
      if (link !== undefined) for (const [f, x] of commitShares(link, known)) counts.set(f, (counts.get(f) ?? 0) + x);
    }
    const byTask =
      (s.issueNumber !== null ? taskFeature.get(`issue${s.issueNumber}`) : undefined) ??
      (s.prNumber !== null ? taskFeature.get(`pr${s.prNumber}`) : undefined);
    const fallback = [top([...counts.entries()]), s.branch === null ? undefined : branchFeature.get(s.branch), byTask].find((f) => f != null && known.has(f)) ?? null;

    const ts = [...(turnsBySession.get(s.id) ?? [])].sort((a, b) => a.turnIndex - b.turnIndex);
    const byMark = markShares(marksBySession.get(s.id) ?? [], ts);
    // 最初の申告より前のターンは、そのあとのコミットがなければ最初に申告した機能（申告は作業の途中で呼ばれやすいため）
    const firstDeclare = (marksBySession.get(s.id) ?? []).find((m) => m.kind === "declare");
    // 対応づけの済んだコミット。「一覧にない作業」と判定されたもの（featureId が null）も、そこまでのターンの行き先として残す
    const commits = (commitsBySession.get(s.id) ?? [])
      .flatMap((sha) => {
        const link = linkOf.get(sha);
        const at = commitAt.get(sha);
        if (link === undefined || at === undefined || (link.featureId !== null && !known.has(link.featureId))) return [];
        return [{ at, shares: commitShares(link, known), confidence: link.confidence ?? null }];
      })
      .sort((a, b) => a.at.localeCompare(b.at));

    // 最後のコミットの時刻（機能が対応づいていないコミットも数える）
    const lastCommitAt = (commitsBySession.get(s.id) ?? []).reduce<string | null>((m, sha) => {
      const at = commitAt.get(sha);
      return at !== undefined && (m === null || at > m) ? at : m;
    }, null);
    const detached = (t: TurnInput) => lastCommitAt !== null && Date.parse(t.startedAt) - Date.parse(lastCommitAt) >= DETACH_AFTER_MS;

    const weights = new Map<string, number>();
    let totalWeight = 0;
    const tokensKnown = ts.length > 0 && ts.every((t) => t.tokens !== null) && ts.some((t) => (t.tokens ?? 0) > 0);
    for (const t of ts) {
      let a: TurnAttribution;
      const mark = byMark.get(t.turnIndex);
      const next = commits.find((c) => c.at >= t.startedAt);
      if (mark !== undefined) a = { shares: mark, featureId: top(mark), method: "mark", confidence: 1 };
      else if (next !== undefined)
        a = { shares: next.shares, featureId: top(next.shares), method: "commit", confidence: next.confidence };
      else if (firstDeclare?.featureId != null && t.turnIndex < firstDeclare.turnIndex)
        a = { shares: [[firstDeclare.featureId, 1]], featureId: firstDeclare.featureId, method: "mark", confidence: 1 };
      else if (fallback !== null && !detached(t)) a = { shares: [[fallback, 1]], featureId: fallback, method: "session", confidence: null };
      else a = { shares: [], featureId: null, method: "none", confidence: null };
      turns.set(turnKey(s.id, t.turnIndex), a);
      const w = tokensKnown ? (t.tokens ?? 0) : 1;
      totalWeight += w;
      for (const [f, x] of a.shares) {
        weights.set(f, (weights.get(f) ?? 0) + w * x);
        if (!firstTurnAt.has(turnKey(s.id, f))) firstTurnAt.set(turnKey(s.id, f), t.startedAt);
      }
    }
    // 割合は、機能が分からないターンも含めた全体に対するもの（合計が 1 に満たない分は一覧にない作業）。
    // ターンの記録がない（古い CLI）ときは、セッションの機能にまとめる
    const final: Shares =
      ts.length === 0 ? (fallback !== null ? [[fallback, 1]] : []) : totalWeight > 0 ? [...weights.entries()].filter(([, w]) => w > 0).map(([f, w]) => [f, w / totalWeight]) : [];
    sessionShares.set(s.id, final);
    sessionFeature.set(s.id, top(final));
  }
  return { turns, sessionShares, sessionFeature, firstTurnAt };
}
