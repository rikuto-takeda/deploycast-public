/**
 * セッションの記録。
 *
 * hooks は並行して動くため、各 hook はローカルのイベントログに1行追記するだけにする（追記は混ざらない）。
 * Stop / SessionEnd のときにイベントログと transcript をまとめて、送信用のスナップショットを作る。
 * イベントログに入るのは時刻・種類・数値・識別子だけで、本文やパスは入れない（transcript のパスは手元での読み取り用）。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type CommandArg, type CommandName, type PromptCheck, type RepoLines, type SessionSnapshot, sessionSnapshotSchema, type ToolName } from "@deploycast/shared";
import { appendLine, writeFileAtomic } from "./fs-util.ts";
import { commitsSince, diffStats, gitState } from "./git.ts";
import { commitStats } from "./rework.ts";
import { emptyCursor, readTranscript, type TranscriptCursor, usageStatus } from "./transcript.ts";

export type SessionEvent =
  | { e: "start"; t: string; source: string | null; model: string | null; head: string | null; repoHmac: string | null }
  /**
   * mode は permission_mode。cmd・arg はプロンプトの先頭のコマンド（ADR 0014）。
   * chk はやり直しの候補か、br・hd は「直前と同じ作業か」を次のプロンプトで比べるためのブランチと HEAD（ADR 0015）。どれも古いイベントログにはない
   */
  | {
      e: "prompt";
      t: string;
      mode?: string | null;
      cmd?: CommandName | null;
      arg?: CommandArg | null;
      chk?: PromptCheck;
      br?: string | null;
      hd?: string | null;
      /** Antigravity：プロンプトの短いハッシュ（手元で、Stop の hook で続けさせたターンを見分けるだけ。送らない。ADR 0037） */
      ph?: string;
    }
  | { e: "stop"; t: string }
  /** edit：ファイルを編集するツールだった（手元で Stop の判定に使うだけ。送らない。ADR 0019） */
  /** ms：ツールの実行時間（PostToolUse の duration_ms。許可待ちの時間から除く） */
  | { e: "tool"; t: string; ok: boolean; edit?: boolean; ms?: number }
  /** エージェントが DeployCast の MCP で機能を申告した（ADR 0019）。機能の番号だけ */
  | { e: "mark"; t: string; kind: "declare" | "complete"; feature: number }
  /**
   * 申告漏れを Stop の hook でエージェントに知らせた。kind：着手の申告（1チャット1回まで）か、完了の申告（コミットごとに1回まで。head はそのときの HEAD）。
   * kind のない古い記録は着手の分
   */
  | { e: "nudge"; t: string; kind?: "declare" | "complete"; head?: string }
  /** 会話の記録が見つからないことを、Stop の hook でユーザーに知らせた（1セッション1回まで。送らない） */
  | { e: "warn"; t: string; kind: "transcript" }
  /** PreToolUse。完了（tool）が来なければ、拒否か中断で実行されなかったとみなす */
  | { e: "toolStart"; t: string }
  /** PermissionRequest：ユーザーに許可を求めた */
  | { e: "ask"; t: string }
  /** PermissionDenied：auto モードで自動的に拒否された */
  | { e: "denied"; t: string }
  | { e: "switch"; t: string; from: string; to: string }
  | { e: "failure"; t: string; kind: string }
  | { e: "end"; t: string; reason: string | null }
  /** リポジトリ全体の言語ごとの行数（その日の最初のセッションだけ。ADR 0010） */
  | { e: "lines"; t: string; lines: RepoLines }
  /** Codex の Interrupt：実行中のターンが中断された */
  | { e: "interrupt"; t: string }
  /** PreCompact：コンテキストの圧縮。auto は自動の圧縮か（分からなければ null。ADR 0010 §7） */
  | { e: "compact"; t: string; auto: boolean | null };

/** hooks の入力のうち、スナップショット作成に使うもの */
export interface SessionContext {
  sessionId: string;
  transcriptPath: string | null;
  cwd: string | null;
  /** どのエージェントのセッションか。transcript の読み方が変わる */
  tool: ToolName;
}

export function safeId(sessionId: string): string {
  return sessionId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 100);
}

export function eventsPath(stateDir: string, sessionId: string): string {
  return join(stateDir, `${safeId(sessionId)}.events.jsonl`);
}

function cursorPath(stateDir: string, sessionId: string): string {
  return join(stateDir, `${safeId(sessionId)}.cursor.json`);
}

/** コミットごとの手戻りの計算結果（ADR 0013）。コミットの中身は変わらないので、次の送信で使い回す */
function commitStatsPath(stateDir: string, sessionId: string): string {
  return join(stateDir, `${safeId(sessionId)}.commits.json`);
}

export function lockPath(stateDir: string, sessionId: string): string {
  return join(stateDir, `${safeId(sessionId)}.lock`);
}

export function recordEvent(stateDir: string, sessionId: string, event: SessionEvent): void {
  appendLine(eventsPath(stateDir, sessionId), JSON.stringify(event));
}

/** 改名前の置き場所から引き継いだ、同じセッションの前半のイベントログ（ADR 0028）。今のログより前に読む */
export function legacyEventsPath(stateDir: string, sessionId: string): string {
  return join(stateDir, `${safeId(sessionId)}.legacy.events.jsonl`);
}

export function readEvents(stateDir: string, sessionId: string): SessionEvent[] {
  return [...readEventFile(legacyEventsPath(stateDir, sessionId)), ...readEventFile(eventsPath(stateDir, sessionId))];
}

function readEventFile(path: string): SessionEvent[] {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return [];
  }
  const events: SessionEvent[] = [];
  for (const line of text.split("\n")) {
    if (line.length === 0) continue;
    try {
      events.push(JSON.parse(line) as SessionEvent);
    } catch {
      // 壊れた行は飛ばす
    }
  }
  return events;
}

/**
 * 読み取り位置を読む。ADR 0034 より前の版の CLI が作った読み取り位置で、hooks のプロンプトが1つもないセッションは、
 * 記録ツールが見ていなかった間のプロンプトを数えるために、最初から読み直す（使用量も最初から数え直すので、二重には数えない）
 */
function loadCursor(stateDir: string, sessionId: string, hasHookPrompts: boolean): TranscriptCursor {
  try {
    const saved = JSON.parse(readFileSync(cursorPath(stateDir, sessionId), "utf8")) as TranscriptCursor;
    if (saved.promptStarts === undefined && !hasHookPrompts) return emptyCursor();
    return { ...emptyCursor(), ...saved };
  } catch {
    return emptyCursor();
  }
}

/** 会話の記録から数えたターンの数（ADR 0034）。hooks のターンの番号は、この数だけ後ろにずれる */
export function unobservedTurnCount(stateDir: string, sessionId: string): number {
  try {
    const saved = JSON.parse(readFileSync(cursorPath(stateDir, sessionId), "utf8")) as TranscriptCursor;
    return saved.promptStarts?.length ?? 0;
  } catch {
    return 0;
  }
}

/**
 * イベントログと transcript から、送信用のスナップショットを作る。
 * transcript の読み取り位置は保存し、次回は続きから読む。
 */
export function buildSnapshot(stateDir: string, ctx: SessionContext, now: Date): SessionSnapshot {
  const events = readEvents(stateDir, ctx.sessionId);
  const hookTurns = buildTurns(events);
  const cursor = loadCursor(stateDir, ctx.sessionId, hookTurns.length > 0);
  if (ctx.transcriptPath !== null) readTranscript(ctx.transcriptPath, cursor, hookTurns.map((t) => t.startedAt), ctx.tool);
  // 記録ツールが見ていなかった間のプロンプト（ADR 0034）。hooks のターンより前に番号をふる
  const unobserved = cursor.promptStarts ?? [];
  const offset = unobserved.length;
  const modeOf = (index: number) => cursor.turnModes?.[String(index)];
  const transcriptTurns: SessionSnapshot["turns"] = unobserved.map((startedAt, index) => {
    const lastAt = cursor.promptLastAt?.[String(index)] ?? null;
    const mode = modeOf(index);
    return {
      index,
      startedAt,
      endedAt: lastAt,
      lastEventAt: lastAt,
      usage: cursor.turnUsage[String(index)] ?? null,
      ...(mode?.planMode !== undefined ? { planMode: mode.planMode } : {}),
      ...(mode?.goalActive !== undefined ? { goalActive: mode.goalActive } : {}),
      ...(mode?.effort !== undefined ? { effort: mode.effort } : {}),
      source: "transcript",
    };
  });
  for (const turn of hookTurns) {
    turn.index += offset;
    turn.usage = cursor.turnUsage[String(turn.index)] ?? null;
    // Codex は Plan・Goal を rollout から読む（ADR 0014）
    const mode = modeOf(turn.index);
    if (mode?.planMode !== undefined) turn.planMode = mode.planMode;
    if (mode?.goalActive !== undefined) turn.goalActive = mode.goalActive;
    if (mode?.effort !== undefined) turn.effort = mode.effort;
  }
  const turns: SessionSnapshot["turns"] = [...transcriptTurns, ...hookTurns];
  writeFileAtomic(cursorPath(stateDir, ctx.sessionId), JSON.stringify(cursor));

  const starts = events.filter((e) => e.e === "start");
  const firstStart = starts[0];
  const lastEnd = events.findLast((e) => e.e === "end");
  // 会話の記録の場所が渡されない（Codex のデスクトップアプリの補助の処理など）：使用量が分からないので、0 ではなく「読めなかった」にする
  const status = ctx.transcriptPath === null ? "parse_failed" : usageStatus(cursor);
  const usage = status === "parse_failed" ? [] : Object.values(cursor.usage);

  const cwd = ctx.cwd;
  const git = cwd !== null ? gitState(cwd) : { branch: null, head: null, remoteUrl: null };
  const baseHead = firstStart?.head ?? null;
  const diff = cwd !== null ? diffStats(cwd, baseHead) : { filesChanged: 0, linesAdded: 0, linesDeleted: 0 };
  const commits = cwd !== null ? commitsSince(cwd, baseHead, firstStart?.t ?? events[0]?.t) : [];

  const snapshot: SessionSnapshot = {
    sessionId: ctx.sessionId,
    toolName: ctx.tool,
    toolVersion: cursor.toolVersion ?? "unknown",
    modelId: firstStart?.model ?? primaryModel(usage) ?? "unknown",
    // 会話の記録から数えた最初のプロンプトまでさかのぼる（使った日の利用にする。ADR 0034）
    startedAt: earliest(unobserved[0], firstStart?.t ?? events[0]?.t) ?? now.toISOString(),
    endedAt: lastEnd?.t ?? null,
    endReason: lastEnd?.reason ?? null,
    startSource: firstStart?.source ?? null,
    repoHmac: starts.findLast((e) => e.repoHmac !== null)?.repoHmac ?? null,
    branch: git.branch,
    headCommit: git.head,
    commits,
    ...diff,
    toolCalls: events.filter((e) => e.e === "tool").length,
    toolErrors: events.filter((e) => e.e === "tool" && !e.ok).length,
    userTurns: events.filter((e) => e.e === "prompt").length + offset,
    usageStatus: status,
    usage,
    turns,
    modelSwitches: events.flatMap((e) =>
      e.e === "switch" ? [{ fromModel: e.from, toModel: e.to, switchedAt: e.t }] : [],
    ),
    failures: events.flatMap((e) => (e.e === "failure" ? [{ kind: e.kind, at: e.t }] : [])),
    repoLines: events.flatMap((e) => (e.e === "lines" ? [e.lines] : [])).at(-1) ?? null,
    commitStats: cwd !== null ? commitStats(commitStatsPath(stateDir, ctx.sessionId), cwd, commits) : [],
    featureMarks: featureMarks(events, offset),
    observedFrom: events[0]?.t ?? null,
    recordedAt: now.toISOString(),
  };
  // 送る前に、サーバーと同じスキーマで検証する（範囲外の値や想定外の項目を出さない）。
  // 上限を超えた項目があっても、セッションを丸ごと捨てずに、その項目だけを直して送る
  return fitToSchema(snapshot);
}

/**
 * スキーマに合わない項目だけを直す。直せなければ投げる（今までどおり、送らずにログに残す）
 * - 長すぎる文字は切り詰める。多すぎる一覧は新しい（後ろの）ものを残す（それより前はサーバーが前回までの分を残している。ADR 0028）
 * - 範囲外の数は上限・下限に合わせる
 * - それ以外で一覧の中の1件が合わなければ、その1件だけを外す
 */
export function fitToSchema(raw: unknown): SessionSnapshot {
  let value: unknown = structuredClone(raw);
  for (let round = 0; round < 10; round++) {
    const r = sessionSnapshotSchema.safeParse(value);
    if (r.success) return r.data;
    let changed = false;
    // 一覧から外すときに番号がずれないよう、後ろの番号から直す。同じ1件に不備が2つあっても、外すのは1回だけ
    const issues = [...r.error.issues].sort((a, b) => comparePaths(b.path, a.path));
    const removed = new Set<string>();
    for (const issue of issues) {
      const fixed = fixIssue(value, issue, removed);
      if (fixed.changed) {
        value = fixed.value;
        changed = true;
      }
    }
    if (!changed) break;
  }
  return sessionSnapshotSchema.parse(value);
}

type Path = readonly PropertyKey[];

function comparePaths(a: Path, b: Path): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const x = a[i];
    const y = b[i];
    if (x === y) continue;
    if (typeof x === "number" && typeof y === "number") return x - y;
    return String(x) < String(y) ? -1 : 1;
  }
  return a.length - b.length;
}

function getAt(root: unknown, path: Path): unknown {
  let v: unknown = root;
  for (const k of path) v = v == null ? undefined : (v as Record<PropertyKey, unknown>)[k];
  return v;
}

function setAt(root: unknown, path: Path, next: unknown): void {
  const parent = getAt(root, path.slice(0, -1)) as Record<PropertyKey, unknown> | undefined;
  const key = path[path.length - 1];
  if (parent != null && key !== undefined) parent[key] = next;
}

interface Issue {
  code: string;
  path: PropertyKey[];
  origin?: string;
  maximum?: number | bigint;
  minimum?: number | bigint;
}

function fixIssue(root: unknown, issue: Issue, removed: Set<string>): { changed: boolean; value: unknown } {
  const path = issue.path;
  const v = getAt(root, path);
  const under = (i: number) => removed.has(JSON.stringify(path.slice(0, i + 1).map(String)));
  // もう外した1件の中の不備は、直さない
  for (let i = 0; i < path.length; i++) if (under(i)) return { changed: false, value: root };
  if (issue.code === "too_big" && issue.maximum !== undefined) {
    const max = Number(issue.maximum);
    if (typeof v === "string") return set(root, path, v.slice(0, max));
    if (Array.isArray(v)) return set(root, path, v.slice(v.length - max));
    if (typeof v === "number") return set(root, path, max);
  }
  if (issue.code === "too_small" && issue.minimum !== undefined && typeof v === "number") return set(root, path, Number(issue.minimum));
  // 一覧の中の1件が合わない：その1件だけを外す
  for (let i = path.length - 1; i >= 0; i--) {
    const index = path[i];
    const list = getAt(root, path.slice(0, i));
    if (typeof index === "number" && Array.isArray(list)) {
      list.splice(index, 1);
      removed.add(JSON.stringify(path.slice(0, i + 1).map(String)));
      return { changed: true, value: root };
    }
  }
  return { changed: false, value: root };
}

function set(root: unknown, path: Path, next: unknown): { changed: boolean; value: unknown } {
  if (path.length === 0) return { changed: false, value: root };
  setAt(root, path, next);
  return { changed: true, value: root };
}

/** エージェントの機能の申告。ターンの番号は、その申告より前のプロンプトの数 − 1（プロンプトより前なら 0） */
export function featureMarks(events: readonly SessionEvent[], offset = 0): NonNullable<SessionSnapshot["featureMarks"]> {
  const out: NonNullable<SessionSnapshot["featureMarks"]> = [];
  let prompts = 0;
  for (const e of events) {
    if (e.e === "prompt") prompts += 1;
    // 会話の記録から数えたターンがあれば、その数だけ後ろにずらす（ADR 0034）
    else if (e.e === "mark") out.push({ turnIndex: offset + Math.max(0, prompts - 1), feature: e.feature, kind: e.kind, at: e.t });
  }
  return out.slice(-1_000);
}

/** 早いほうの時刻（どちらもなければ undefined） */
function earliest(a: string | undefined, b: string | undefined): string | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return Date.parse(a) <= Date.parse(b) ? a : b;
}

/** 出力トークンが一番多いモデル */
function primaryModel(usage: readonly { modelId: string; outputTokens: number }[]): string | null {
  let best: { modelId: string; outputTokens: number } | null = null;
  for (const u of usage) if (best === null || u.outputTokens > best.outputTokens) best = u;
  return best?.modelId ?? null;
}

/** 重なる区間をまとめた長さ（ミリ秒） */
function unionMs(intervals: readonly [number, number][]): number {
  const sorted = intervals.filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b) && b > a).sort((x, y) => x[0] - y[0]);
  let total = 0;
  let cur: [number, number] | null = null;
  for (const [a, b] of sorted) {
    if (cur !== null && a <= cur[1]) cur[1] = Math.max(cur[1], b);
    else {
      if (cur !== null) total += cur[1] - cur[0];
      cur = [a, b];
    }
  }
  return total + (cur === null ? 0 : cur[1] - cur[0]);
}

/** CLI は schemaVersion 2・4・5 のターンの項目をすべて埋めて送る */
type Turn = { [K in keyof SessionSnapshot["turns"][number]]-?: Exclude<SessionSnapshot["turns"][number][K], undefined> };

/**
 * プロンプト送信から、次のプロンプトの前の最後の Stop までを1ターンとする。
 * Goal モードなどでプロンプトなしに続いた分は、同じターンにまとめて continuations に数える（ADR 0014）。
 * Stop が来ないまま次のプロンプトが来たターンは、ユーザーが中断したとみなす（Stop は中断では発火しない）。
 * ただし、最初からあるコマンドで始まり何も起きなかったターン（/fast など AI を動かさないコマンド）は中断に数えない。
 * 使用量（usage）は transcript を読んだ後に埋める。
 */
export function buildTurns(events: readonly SessionEvent[]): Turn[] {
  const turns: Turn[] = [];
  let toolStarts = 0;
  let stops = 0;
  // 失敗したツール呼び出しの後、AI がまだ次のツールを呼んでいない
  let failedPending = false;
  // 許可を求めて、まだ答えが分からない時刻（並列のツールでは複数）と、そのターンの許可待ちの区間
  let asks: number[] = [];
  let waits: [number, number][] = [];
  const closeAsk = (at: number, all: boolean) => {
    const pending = all ? asks : asks.slice(0, 1);
    asks = all ? [] : asks.slice(1);
    for (const a of pending) waits.push([a, Math.max(a, at)]);
  };
  const finish = () => {
    const last = turns.at(-1);
    if (last === undefined) return;
    last.toolsNotCompleted = Math.max(0, toolStarts - last.toolCalls);
    last.continuations = Math.max(0, stops - 1);
    closeAsk(Date.parse(last.lastEventAt ?? last.startedAt), true);
    last.permissionWaitSeconds = Math.round(unionMs(waits) / 1000);
    waits = [];
  };
  for (const e of events) {
    const last = turns.at(-1);
    if (last !== undefined && e.e !== "prompt" && e.t >= last.startedAt) last.lastEventAt = e.t;
    if (e.e === "prompt") {
      finish();
      // 自作のコマンドはプロンプトに展開されて AI が動くので、例外にしない
      const commandOnly = last?.command != null && last.command !== "custom" && last.toolCalls === 0 && toolStarts === 0;
      if (last !== undefined && last.endedAt === null && !commandOnly) last.interrupted = true;
      toolStarts = 0;
      stops = 0;
      failedPending = false;
      const command = e.cmd ?? null;
      turns.push({
        index: turns.length,
        startedAt: e.t,
        endedAt: null,
        permissionMode: e.mode ?? null,
        interrupted: false,
        toolCalls: 0,
        toolErrors: 0,
        toolsNotCompleted: 0,
        permissionAsks: 0,
        autoDenials: 0,
        usage: null,
        command,
        commandArg: command === null ? null : (e.arg ?? null),
        planMode: e.mode === "plan",
        goalActive: command === "goal" && e.arg === "text",
        continuations: 0,
        effort: null,
        selfCorrections: 0,
        promptCheck: e.chk ?? "none",
        permissionWaitSeconds: 0,
        lastEventAt: null,
        compactions: 0,
        autoCompactions: 0,
        source: "hooks",
      });
    } else if (last === undefined) {
      continue;
    } else if (e.e === "stop") {
      stops += 1;
      last.endedAt = e.t;
      closeAsk(Date.parse(e.t), true);
    } else if (e.e === "failure") {
      if (last.endedAt === null) last.endedAt = e.t;
      closeAsk(Date.parse(e.t), true);
    } else if (e.e === "interrupt") {
      last.interrupted = true;
      if (last.endedAt === null) last.endedAt = e.t;
      closeAsk(Date.parse(e.t), true);
    } else if (e.e === "tool") {
      // 許可を求めたツールが終わった：答えるまでの時間は、終わった時刻から実行時間を引いたところまで
      if (asks.length > 0) closeAsk(Date.parse(e.t) - (e.ms !== undefined && e.ms >= 0 ? e.ms : 0), false);
      if (failedPending) last.selfCorrections += 1;
      failedPending = !e.ok;
      last.toolCalls += 1;
      if (!e.ok) last.toolErrors += 1;
    } else if (e.e === "toolStart") {
      // 失敗の後に AI が続けてツールを呼んだ：自分で直そうとした（ADR 0015）
      if (failedPending) last.selfCorrections += 1;
      failedPending = false;
      toolStarts += 1;
    } else if (e.e === "compact") {
      last.compactions += 1;
      if (e.auto === true) last.autoCompactions += 1;
    } else if (e.e === "ask") {
      last.permissionAsks += 1;
      asks.push(Date.parse(e.t));
    } else if (e.e === "denied") {
      last.autoDenials += 1;
      if (asks.length > 0) closeAsk(Date.parse(e.t), false);
    }
  }
  finish();
  return turns;
}
