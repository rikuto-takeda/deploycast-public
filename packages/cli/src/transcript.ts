/**
 * Claude Code の transcript（JSONL）から、モデルとトークン数だけを取り出す（ADR 0002）。
 *
 * 形式は公式に文書化されていないため、次の方針で読む（要件定義書 §4.1.1）：
 * - 前回読んだ位置から続きだけを読む。書きかけの最終行は次回に回す
 * - 1つの API 応答は複数行に分かれて同じ usage が繰り返されるため、message.id で重複を除く
 * - サブエージェントの transcript（<session>/subagents/*.jsonl）もあわせて読む
 * - model が "<synthetic>" の行は API 呼び出しではないので数えない
 * - 想定した形でない assistant 行は「読めなかった行」として数え、usageStatus に反映する
 * - 本文（message.content）には触れない
 * - 行の timestamp と、hooks で記録したターンの開始時刻を突き合わせ、ターンごとの使用量も数える（ADR 0007）
 * - 記録ツールが見ていなかった間（最初の hooks のプロンプトより前）のプロンプトは、行の種類と時刻だけから数える（ADR 0034）。
 *   Claude Code は user 行の promptId ごと（なければ origin.kind が human の行）、Codex は event_msg の task_started・turn_started
 *
 * Codex のセッションログ（rollout。~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl）も同じ仕組みで読む（要件 §4.1.5）：
 * - `turn_context` の model を覚え、`event_msg` の `token_count` の `info.last_token_usage` を、そのモデルの1回の呼び出しとして数える
 * - 同じ `info` が続けて書かれたら1回だけ数える。`info` が null の行（レート制限の通知）は数えない
 * - `input_tokens` はキャッシュ読み込み（`cached_input_tokens`）を含む前提で、差し引いて入力にする（OpenAI の usage の数え方）
 * - 形式は公式に安定したものとはされていない。実際のログでの確認はまだ（要件 §12 残課題）
 * - モード（ADR 0014）：`turn_context.collaboration_mode.mode` で Plan、`thread_settings_applied` の `service_tier` で fast、
 *   `thread_goal_updated` の `goal.status` で Goal を見る。Goal の条件の文章（objective）は読まない
 *
 * Antigravity の会話の記録（~/.gemini/<製品>/brain/<会話ID>/.system_generated/logs/transcript_full.jsonl）も読む（要件 §4.1.5a、ADR 0037）：
 * - `input_tokens` を持つ行（PLANNER_RESPONSE・CHECKPOINT）を1回の呼び出しとして数える。`step_index` で重複を除く
 * - `input_tokens` はキャッシュの読み込み（`cache_read_tokens`）を含まない。キャッシュの書き込みと思考トークンの数は記録にない
 * - モデルは行の `model`。末尾の推論の強さはターンの推論設定にも入れる。CHECKPOINT にはモデルがないので、直前のモデルにする
 * - 本文（content・thinking・tool_calls）は読まない
 */
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { geminiEffort, type ModelUsage, type ToolName, type TurnUsage, type UsageStatus } from "@deploycast/shared";
import { antigravityVersion, subagentTranscripts } from "./antigravity.ts";

export interface TranscriptCursor {
  /** ファイルごとの読み取り済みバイト位置 */
  offsets: Record<string, number>;
  seenMessageIds: string[];
  /** キーは `${modelId}|${speed}|${inferenceGeo}` */
  usage: Record<string, ModelUsage>;
  recognized: number;
  unrecognized: number;
  /** transcript の version（= Claude Code のバージョン） */
  toolVersion: string | null;
  /** キーはターン番号。最初のプロンプトより前の応答は数えない */
  turnUsage: Record<string, TurnUsage>;
  /** Codex：直近の turn_context のモデルと、直前の token_count の info（重複を除くため） */
  codexModel?: string | null;
  codexLastInfo?: string | null;
  /** Antigravity：直近の行のモデル（CHECKPOINT の行にはモデルがない） */
  antigravityModel?: string | null;
  /** Codex：直近の service_tier と、Goal が動いているか（ADR 0014） */
  codexServiceTier?: string | null;
  codexGoalActive?: boolean;
  /** キーはターン番号。Plan・Goal（Codex だけ）と推論設定（両方）。ADR 0014 */
  turnModes?: Record<string, { planMode?: boolean; goalActive?: boolean; effort?: string }>;
  /**
   * 記録ツールが見ていなかった間のプロンプトの開始時刻（古い順。ADR 0034）。hooks のターンより前に番号をふる。
   * この項目がない読み取り位置は、ADR 0034 より前の版の CLI が作ったもの
   */
  promptStarts?: string[];
  /** 数えたプロンプト（Claude Code の promptId など）。続きから読んだときに数え直さないため */
  seenPrompts?: string[];
  /** キーは promptStarts の番号。そのターンで最後に使用量が記録された時刻 */
  promptLastAt?: Record<string, string>;
}

/** 最初の hooks のプロンプトより、これだけ前のプロンプトだけを会話の記録から数える（それより後は hooks で数えている） */
export const UNOBSERVED_MARGIN_MS = 60_000;

export type TranscriptFormat = ToolName;

export function emptyCursor(): TranscriptCursor {
  return {
    offsets: {},
    seenMessageIds: [],
    usage: {},
    recognized: 0,
    unrecognized: 0,
    toolVersion: null,
    turnUsage: {},
    codexModel: null,
    codexLastInfo: null,
    promptStarts: [],
    seenPrompts: [],
    promptLastAt: {},
  };
}

/** transcript 本体と、サブエージェントの transcript の一覧 */
export function transcriptFiles(transcriptPath: string): string[] {
  const files = [transcriptPath];
  const subDir = join(transcriptPath.replace(/\.jsonl$/, ""), "subagents");
  try {
    for (const name of readdirSync(subDir).sort()) {
      if (name.endsWith(".jsonl")) files.push(join(subDir, name));
    }
  } catch {
    // サブエージェントを使っていなければディレクトリはない
  }
  return files;
}

interface ReadState {
  cursor: TranscriptCursor;
  seen: Set<string>;
  /** ターンの開始時刻（ミリ秒、昇順）。会話の記録から数えたターン、hooks のターンの順 */
  turnStarts: number[];
  /** hooks のターンの開始時刻（ミリ秒、昇順） */
  hookStarts: readonly number[];
  seenPrompts: Set<string>;
  subagent: boolean;
  format: TranscriptFormat;
  /** 読んでいるファイルの短い目印（Antigravity の step_index の重複を、ファイルごとに除くため） */
  fileKey: string;
}

/**
 * 前回の続きを読み、cursor を更新する（cursor を書き換える）。
 * turnStarts（ターンの開始時刻、古い順）を渡すと、ターンごとの使用量も数える。
 */
export function readTranscript(
  transcriptPath: string,
  cursor: TranscriptCursor,
  turnStarts: readonly string[] = [],
  format: TranscriptFormat = "claude-code",
): void {
  // 圧縮されたログ（.zst）は続きから読めないので、読めなかったとして扱う
  if (!existsSync(transcriptPath) || transcriptPath.endsWith(".zst")) {
    cursor.unrecognized += 1;
    return;
  }
  const seen = new Set(cursor.seenMessageIds);
  // Antigravity の記録の時刻は秒まで（切り捨て）なので、ターンの始まりも秒に切り捨てて突き合わせる（ADR 0037）
  const hookStarts = turnStarts.map((t) => (format === "antigravity" ? Math.floor(Date.parse(t) / 1000) * 1000 : Date.parse(t)));
  cursor.promptStarts ??= [];
  const seenPrompts = new Set(cursor.seenPrompts ?? []);
  const state = { cursor, seen, seenPrompts, hookStarts, turnStarts: [...cursor.promptStarts.map((t) => Date.parse(t)), ...hookStarts], format };
  // 本体を先に読む（サブエージェントの応答も、本体で数えたプロンプトのターンに割り当てる）
  const files = format === "codex" ? [transcriptPath] : format === "antigravity" ? [transcriptPath, ...subagentTranscripts(transcriptPath)] : transcriptFiles(transcriptPath);
  if (format === "antigravity" && cursor.toolVersion === null) cursor.toolVersion = antigravityVersion(transcriptPath);
  for (const file of files) {
    readFileIncrement(file, { ...state, subagent: file !== transcriptPath, fileKey: basename(dirname(dirname(dirname(file)))).slice(0, 12) });
  }
  cursor.seenMessageIds = [...seen];
  cursor.seenPrompts = [...seenPrompts];
}

const CHUNK = 1 << 20;

function readFileIncrement(file: string, state: ReadState): void {
  const { cursor } = state;
  let fd: number;
  try {
    fd = openSync(file, "r");
  } catch {
    return;
  }
  try {
    const size = fstatSync(fd).size;
    let offset = cursor.offsets[file] ?? 0;
    // ファイルが短くなっていたら（作り直された等）先頭から読み直す。重複は message.id で除かれる
    if (offset > size) offset = 0;

    let carry = Buffer.alloc(0);
    let position = offset;
    while (position < size) {
      const buf = Buffer.alloc(Math.min(CHUNK, size - position));
      const n = readSync(fd, buf, 0, buf.length, position);
      if (n <= 0) break;
      position += n;
      const data = carry.length > 0 ? Buffer.concat([carry, buf.subarray(0, n)]) : buf.subarray(0, n);
      const lastNewline = data.lastIndexOf(0x0a);
      if (lastNewline === -1) {
        carry = Buffer.from(data);
        continue;
      }
      for (const line of data.subarray(0, lastNewline).toString("utf8").split("\n")) {
        if (line.trim().length > 0) applyLine(line, state);
      }
      // 書きかけの最終行（改行より後ろ）は読み取り済みにしない
      carry = Buffer.from(data.subarray(lastNewline + 1));
      offset = position - carry.length;
    }
    cursor.offsets[file] = offset;
  } finally {
    closeSync(fd);
  }
}

type Extracted =
  | { kind: "ignore" }
  | { kind: "unrecognized" }
  | { kind: "usage"; messageId: string | null; usage: ModelUsage; at: number | null; fast: boolean }
  /** Codex のターンのモード。そのときのターンに記録する */
  | { kind: "mode"; at: number | null; planMode?: boolean; goalActive?: boolean; effort?: string };

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.trunc(v) : null;
}

function obj(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/**
 * Claude Code 2.x の assistant 行の読み方。
 * 形式が変わったら、バージョンで分岐する読み方をここに足す。
 */
export function extractClaudeCodeV2(line: Record<string, unknown>): Extracted {
  if (line["type"] !== "assistant") return { kind: "ignore" };
  const message = obj(line["message"]);
  const model = message?.["model"];
  const usage = obj(message?.["usage"]);
  if (message === null || typeof model !== "string" || usage === null) return { kind: "unrecognized" };
  if (model === "<synthetic>") return { kind: "ignore" };

  const input = num(usage["input_tokens"]);
  const output = num(usage["output_tokens"]);
  if (input === null || output === null) return { kind: "unrecognized" };

  const cacheCreation = obj(usage["cache_creation"]);
  const write5m = num(cacheCreation?.["ephemeral_5m_input_tokens"]);
  const write1h = num(cacheCreation?.["ephemeral_1h_input_tokens"]);
  // TTL別の内訳がなければ、合計を5分扱いにする
  const writeTotal = num(usage["cache_creation_input_tokens"]) ?? 0;

  const details = obj(usage["output_tokens_details"]);
  const geo = usage["inference_geo"];
  const id = message["id"];
  const at = typeof line["timestamp"] === "string" ? Date.parse(line["timestamp"]) : Number.NaN;

  return {
    kind: "usage",
    messageId: typeof id === "string" ? id : null,
    at: Number.isNaN(at) ? null : at,
    fast: usage["speed"] === "fast",
    usage: {
      modelId: model,
      speed: usage["speed"] === "fast" ? "fast" : "standard",
      inferenceGeo: typeof geo === "string" ? geo : null,
      inputTokens: input,
      outputTokens: output,
      cacheReadTokens: num(usage["cache_read_input_tokens"]) ?? 0,
      cacheWrite5mTokens: write5m ?? (write1h === null ? writeTotal : 0),
      cacheWrite1hTokens: write1h ?? 0,
      thinkingTokens: num(details?.["thinking_tokens"]),
      requests: 1,
    },
  };
}

/** service_tier のうち fast とみなすもの */
const CODEX_FAST_TIERS = new Set(["fast", "priority"]);

/**
 * Codex の rollout の1行。turn_context でモデルを覚え、token_count を1回の呼び出しとして返す
 */
export function extractCodex(line: Record<string, unknown>, cursor: TranscriptCursor): Extracted {
  const payload = obj(line["payload"]);
  if (payload === null) return { kind: "ignore" };
  const ts = typeof line["timestamp"] === "string" ? Date.parse(line["timestamp"]) : Number.NaN;
  const at = Number.isNaN(ts) ? null : ts;
  if (line["type"] === "session_meta") {
    if (typeof payload["cli_version"] === "string") cursor.toolVersion = payload["cli_version"];
    return { kind: "ignore" };
  }
  if (line["type"] === "turn_context") {
    if (typeof payload["model"] === "string") cursor.codexModel = payload["model"];
    const mode = obj(payload["collaboration_mode"])?.["mode"];
    const effort = payload["effort"];
    return {
      kind: "mode",
      at,
      ...(typeof mode === "string" ? { planMode: mode === "plan" } : {}),
      goalActive: cursor.codexGoalActive === true,
      ...(typeof effort === "string" ? { effort: effort.slice(0, 20) } : {}),
    };
  }
  if (line["type"] !== "event_msg") return { kind: "ignore" };
  if (payload["type"] === "thread_settings_applied") {
    const tier = obj(payload["thread_settings"])?.["service_tier"];
    cursor.codexServiceTier = typeof tier === "string" ? tier : null;
    return { kind: "ignore" };
  }
  if (payload["type"] === "thread_goal_updated") {
    // 条件の文章（objective）は読まない。状態だけ
    const status = obj(payload["goal"])?.["status"];
    cursor.codexGoalActive = status === "active";
    return cursor.codexGoalActive ? { kind: "mode", at, goalActive: true } : { kind: "ignore" };
  }
  if (payload["type"] !== "token_count") return { kind: "ignore" };
  const info = obj(payload["info"]);
  if (info === null) return { kind: "ignore" }; // レート制限の通知など
  const signature = JSON.stringify(info);
  if (signature === cursor.codexLastInfo) return { kind: "ignore" };
  cursor.codexLastInfo = signature;
  const last = obj(info["last_token_usage"]);
  const model = cursor.codexModel ?? null;
  const input = num(last?.["input_tokens"]);
  const output = num(last?.["output_tokens"]);
  if (last === null || model === null || input === null || output === null) return { kind: "unrecognized" };
  const cached = Math.min(num(last["cached_input_tokens"]) ?? 0, input);
  return {
    kind: "usage",
    messageId: null,
    at,
    // 単価の判定には使わない（speed は standard のまま。ADR 0014 §3）
    fast: CODEX_FAST_TIERS.has(cursor.codexServiceTier ?? ""),
    usage: {
      modelId: model,
      speed: "standard",
      inferenceGeo: null,
      inputTokens: input - cached,
      outputTokens: output,
      cacheReadTokens: cached,
      cacheWrite5mTokens: 0,
      cacheWrite1hTokens: 0,
      thinkingTokens: num(last["reasoning_output_tokens"]),
      requests: 1,
    },
  };
}

/**
 * Antigravity の会話の記録の1行。input_tokens を持つ行を1回の呼び出しとして返す（ADR 0037）
 */
export function extractAntigravity(line: Record<string, unknown>, cursor: TranscriptCursor, fileKey = ""): Extracted {
  const model = typeof line["model"] === "string" && line["model"].length > 0 ? line["model"] : null;
  if (model !== null) cursor.antigravityModel = model;
  if (!("input_tokens" in line)) {
    // 終わったモデルの応答に使用量がない：形式が変わった
    return line["type"] === "PLANNER_RESPONSE" && line["status"] === "DONE" ? { kind: "unrecognized" } : { kind: "ignore" };
  }
  const input = num(line["input_tokens"]);
  const output = num(line["output_tokens"]);
  const modelId = model ?? cursor.antigravityModel ?? null;
  if (input === null || output === null || modelId === null) return { kind: "unrecognized" };
  const ts = typeof line["created_at"] === "string" ? Date.parse(line["created_at"]) : Number.NaN;
  const step = line["step_index"];
  return {
    kind: "usage",
    messageId: typeof step === "number" ? `ag:${fileKey}:${step}` : null,
    at: Number.isNaN(ts) ? null : ts,
    fast: false,
    usage: {
      modelId,
      speed: "standard",
      inferenceGeo: null,
      inputTokens: input,
      outputTokens: output,
      cacheReadTokens: num(line["cache_read_tokens"]) ?? 0,
      cacheWrite5mTokens: 0,
      cacheWrite1hTokens: 0,
      thinkingTokens: null,
      requests: 1,
    },
  };
}

function applyLine(text: string, state: ReadState): void {
  const { cursor, seen } = state;
  let line: Record<string, unknown> | null;
  try {
    line = obj(JSON.parse(text));
  } catch {
    // assistant 行かどうかも分からない壊れた行は数えない（書きかけの行は既に除外している）
    return;
  }
  if (line === null) return;
  if (state.format === "claude-code" && typeof line["version"] === "string") cursor.toolVersion = line["version"];
  if (!state.subagent) notePrompt(line, state);
  // 推論設定：応答の行の effort（ターンの最後の値）。ADR 0014
  if (state.format === "claude-code" && line["type"] === "assistant" && typeof line["effort"] === "string" && !state.subagent) {
    const ts = typeof line["timestamp"] === "string" ? Date.parse(line["timestamp"]) : Number.NaN;
    if (!Number.isNaN(ts)) applyMode({ kind: "mode", at: ts, effort: line["effort"].slice(0, 20) }, state);
  }

  const extracted =
    state.format === "codex" ? extractCodex(line, cursor) : state.format === "antigravity" ? extractAntigravity(line, cursor, state.fileKey) : extractClaudeCodeV2(line);
  if (extracted.kind === "ignore") return;
  if (extracted.kind === "mode") {
    applyMode(extracted, state);
    return;
  }
  if (extracted.kind === "unrecognized") {
    cursor.unrecognized += 1;
    return;
  }
  if (extracted.messageId !== null) {
    if (seen.has(extracted.messageId)) return;
    seen.add(extracted.messageId);
  }
  cursor.recognized += 1;
  addUsage(cursor, extracted.usage);
  // Antigravity：モデル ID の末尾の推論の強さを、ターンの推論設定にする（ADR 0014・0037）
  if (state.format === "antigravity" && !state.subagent && extracted.at !== null) {
    const effort = geminiEffort(extracted.usage.modelId);
    if (effort !== null) applyMode({ kind: "mode", at: extracted.at, effort }, state);
  }
  const turn = extracted.at === null ? -1 : turnAt(state.turnStarts, extracted.at);
  if (turn >= 0) addTurnUsage(cursor, turn, extracted.usage, state.subagent, extracted.fast);
  // 会話の記録から数えたターンは Stop の知らせがないので、最後に使用量が記録された時刻を終わりの目安にする
  if (turn >= 0 && extracted.at !== null && turn < (cursor.promptStarts?.length ?? 0)) {
    const at = new Date(extracted.at).toISOString();
    const last = (cursor.promptLastAt ??= {})[String(turn)];
    if (last === undefined || last < at) cursor.promptLastAt[String(turn)] = at;
  }
}

/**
 * プロンプトの始まりの行か（行の種類と時刻だけを見る。本文は読まない。ADR 0034）。
 * 返すのは、続きから読んだときに数え直さないための目印と時刻
 */
export function promptLine(line: Record<string, unknown>, format: TranscriptFormat): { key: string; at: number } | null {
  if (format === "antigravity") {
    const at = typeof line["created_at"] === "string" ? Date.parse(line["created_at"]) : Number.NaN;
    if (Number.isNaN(at) || line["type"] !== "USER_INPUT" || line["source"] !== "USER_EXPLICIT") return null;
    return { key: `s:${String(line["step_index"] ?? line["created_at"])}`, at };
  }
  const ts = typeof line["timestamp"] === "string" ? Date.parse(line["timestamp"]) : Number.NaN;
  if (Number.isNaN(ts)) return null;
  if (format === "codex") {
    const type = obj(line["payload"])?.["type"];
    return line["type"] === "event_msg" && (type === "task_started" || type === "turn_started") ? { key: `t:${line["timestamp"] as string}`, at: ts } : null;
  }
  if (line["type"] !== "user" || line["isSidechain"] === true) return null;
  const promptId = line["promptId"];
  if (typeof promptId === "string" && promptId.length > 0) return { key: `p:${promptId}`, at: ts };
  if (obj(line["origin"])?.["kind"] === "human" && line["isMeta"] !== true) return { key: `u:${String(line["uuid"] ?? line["timestamp"])}`, at: ts };
  return null;
}

/** hooks のプロンプトより前のプロンプトなら、会話の記録から数えたターンとして足す */
function notePrompt(line: Record<string, unknown>, state: ReadState): void {
  const p = promptLine(line, state.format);
  if (p === null || state.seenPrompts.has(p.key)) return;
  state.seenPrompts.add(p.key);
  const firstHook = state.hookStarts[0];
  if (firstHook !== undefined && p.at > firstHook - UNOBSERVED_MARGIN_MS) return;
  const starts = (state.cursor.promptStarts ??= []);
  const lastAt = starts.at(-1);
  // 時刻が前後した行は数えない（ターンの順番が崩れるため）
  if (lastAt !== undefined && Date.parse(lastAt) > p.at) return;
  starts.push(new Date(p.at).toISOString());
  state.turnStarts.splice(starts.length - 1, 0, p.at);
}

function applyMode(mode: Extract<Extracted, { kind: "mode" }>, state: ReadState): void {
  const turn = mode.at === null ? -1 : turnAt(state.turnStarts, mode.at);
  if (turn < 0) return;
  const m = ((state.cursor.turnModes ??= {})[String(turn)] ??= {});
  // ターンの途中で一度でも Plan・Goal になれば、そのターンは Plan・Goal とする。推論設定は最後の値
  if (mode.planMode !== undefined) m.planMode = (m.planMode ?? false) || mode.planMode;
  if (mode.goalActive !== undefined) m.goalActive = (m.goalActive ?? false) || mode.goalActive;
  if (mode.effort !== undefined) m.effort = mode.effort;
}

/** その時刻に進行中だったターン（開始時刻がその時刻以前で一番新しいもの）。なければ -1 */
function turnAt(starts: readonly number[], at: number): number {
  let found = -1;
  for (let i = 0; i < starts.length; i++) {
    if ((starts[i] ?? Infinity) <= at) found = i;
    else break;
  }
  return found;
}

function addTurnUsage(cursor: TranscriptCursor, turn: number, u: ModelUsage, subagent: boolean, fast: boolean): void {
  const write = u.cacheWrite5mTokens + u.cacheWrite1hTokens;
  const context = u.inputTokens + u.cacheReadTokens + write;
  const acc = (cursor.turnUsage[String(turn)] ??= {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    requests: 0,
    maxContextTokens: 0,
    subagentRequests: 0,
    subagentTokens: 0,
    fastRequests: 0,
    thinkingTokens: null,
    subagentInputTokens: 0,
    subagentCacheReadTokens: 0,
    subagentOutputTokens: 0,
  });
  acc.inputTokens += u.inputTokens;
  acc.outputTokens += u.outputTokens;
  acc.cacheReadTokens += u.cacheReadTokens;
  acc.cacheWriteTokens += write;
  acc.requests += u.requests;
  acc.maxContextTokens = Math.max(acc.maxContextTokens, context);
  // 古い読み取り位置のファイルから続けたときは項目がない
  if (fast) acc.fastRequests = (acc.fastRequests ?? 0) + u.requests;
  else acc.fastRequests ??= 0;
  // 推論トークン：どの呼び出しにも記録がなければ null（0 と区別する）。古い読み取り位置のファイルには項目がない
  acc.thinkingTokens = (acc.thinkingTokens ?? null) === null && u.thinkingTokens === null ? null : (acc.thinkingTokens ?? 0) + (u.thinkingTokens ?? 0);
  if (subagent) {
    acc.subagentRequests += u.requests;
    acc.subagentTokens += context + u.outputTokens;
    acc.subagentInputTokens = (acc.subagentInputTokens ?? 0) + u.inputTokens + write;
    acc.subagentCacheReadTokens = (acc.subagentCacheReadTokens ?? 0) + u.cacheReadTokens;
    acc.subagentOutputTokens = (acc.subagentOutputTokens ?? 0) + u.outputTokens;
  }
}

function addUsage(cursor: TranscriptCursor, u: ModelUsage): void {
  const key = `${u.modelId}|${u.speed}|${u.inferenceGeo ?? ""}`;
  const acc = cursor.usage[key];
  if (acc === undefined) {
    cursor.usage[key] = { ...u };
    return;
  }
  acc.inputTokens += u.inputTokens;
  acc.outputTokens += u.outputTokens;
  acc.cacheReadTokens += u.cacheReadTokens;
  acc.cacheWrite5mTokens += u.cacheWrite5mTokens;
  acc.cacheWrite1hTokens += u.cacheWrite1hTokens;
  acc.thinkingTokens =
    acc.thinkingTokens === null && u.thinkingTokens === null ? null : (acc.thinkingTokens ?? 0) + (u.thinkingTokens ?? 0);
  acc.requests += u.requests;
}

export function usageStatus(cursor: TranscriptCursor): UsageStatus {
  if (cursor.unrecognized === 0) return "ok";
  return cursor.recognized > 0 ? "partial" : "parse_failed";
}
