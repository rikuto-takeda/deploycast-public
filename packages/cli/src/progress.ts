/**
 * 機能の着手・完了を、チャット単位でエージェントに申告させる（ADR 0019）。ユーザーには何も聞かない。
 * - SessionStart：手元にキャッシュした機能の一覧と短い指示を、エージェントの文脈に入れる
 * - PostToolUse：DeployCast の MCP の declare_task / complete_task の呼び出しを、機能の番号だけイベントログに残す
 * - Stop：エージェントにもう1ターン続けさせて申告させる。ユーザーには聞かない
 *   - ファイルを編集したのに申告がない（1チャット1回まで）
 *   - 着手を申告した機能に完了の申告がないまま、新しいコミットができた（コミットごとに1回まで）
 *
 * SessionStart・Stop の2つは、出力をエージェントに渡すため待つ（async にしない）hook として登録する。
 * ここでは手元のファイルと git だけを見て、通信はしない（一覧の更新は送信のついでに async の hook で行う）
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isGitHubRepo, normalizeRemoteUrl, repoHmac } from "@deploycast/shared";
import { contextOutput, continueOutput } from "./antigravity.ts";
import { type Credentials, readCredentials } from "./credentials.ts";
import { writeFileAtomic } from "./fs-util.ts";
import { gitState } from "./git.ts";
import type { Tool } from "./hook.ts";
import type { Paths } from "./paths.ts";
import { readEvents, recordEvent, type SessionEvent } from "./session.ts";

/** 一覧を取り直す間隔 */
export const TASKS_REFRESH_MS = 60 * 60 * 1000;
/** 文脈に入れる一覧の上限（Claude Code の additionalContext は1万文字まで） */
const MAX_TASKS = 200;
const MAX_NAME = 60;

export interface CachedTask {
  number: number;
  name: string;
  state: string;
  /** 作業中のうち完了候補（完了の申告の push 待ちなど） */
  candidate?: boolean;
}

interface TaskCache {
  fetchedAt: string;
  tasks: CachedTask[];
}

/** ファイルを編集するツールの名前（Claude Code・Codex・Antigravity）。中身は読まない */
const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit", "apply_patch", "write_file", "edit_file"]);

export function isEditTool(toolName: string | null): boolean {
  return toolName !== null && EDIT_TOOLS.has(toolName);
}

/**
 * DeployCast の MCP の申告なら、種類と機能の番号を返す。
 * ツールの名前は mcp__<登録名>__<ツール名>。登録名はユーザーが決めるので、deploycast を含むものを DeployCast とみなす
 */
export function markFromTool(toolName: string | null, toolInput: unknown): { kind: "declare" | "complete"; feature: number } | null {
  const m = toolName === null ? null : /^mcp__(.+)__(declare_task|complete_task)$/.exec(toolName);
  if (m === null || !/deploycast/i.test(m[1] ?? "")) return null;
  const feature = typeof toolInput === "object" && toolInput !== null ? (toolInput as Record<string, unknown>)["feature"] : undefined;
  if (typeof feature !== "number" || !Number.isInteger(feature) || feature < 1 || feature > 10_000) return null;
  return { kind: m[2] === "declare_task" ? "declare" : "complete", feature };
}

function cachePath(stateDir: string, hmac: string): string {
  return join(stateDir, `tasks-${hmac.slice(0, 32)}.json`);
}

export function readTaskCache(stateDir: string, hmac: string): TaskCache | null {
  try {
    const raw = JSON.parse(readFileSync(cachePath(stateDir, hmac), "utf8")) as TaskCache;
    return typeof raw.fetchedAt === "string" && Array.isArray(raw.tasks) ? raw : null;
  } catch {
    return null;
  }
}

/** 一覧が古ければ、読み取り用キーで取り直す。失敗しても何もしない（前の一覧を使い続ける） */
export async function refreshTaskCache(
  paths: Paths,
  creds: Credentials,
  hmac: string,
  tool: Tool,
  opts: { now: Date; fetch?: typeof fetch; timeoutMs: number },
): Promise<void> {
  if (creds.readKey === undefined || !mcpRegistered(paths, tool)) return;
  const cached = readTaskCache(paths.stateDir, hmac);
  if (cached !== null && opts.now.getTime() - Date.parse(cached.fetchedAt) < TASKS_REFRESH_MS) return;
  try {
    const res = await (opts.fetch ?? fetch)(new URL("/v1/mcp/tasks", creds.apiUrl), {
      method: "POST",
      headers: { authorization: `Bearer ${creds.readKey}`, "content-type": "application/json" },
      body: JSON.stringify({ repoHmac: hmac }),
      signal: AbortSignal.timeout(opts.timeoutMs),
    });
    // 追加されていないリポジトリなら空の一覧を覚えておく（毎回問い合わせない）
    if (!res.ok && res.status !== 404) return;
    const body = res.ok ? ((await res.json()) as { tasks?: unknown }) : { tasks: [] };
    const tasks = Array.isArray(body.tasks)
      ? body.tasks.flatMap((t: unknown) => {
          const r = t as Record<string, unknown>;
          return typeof r["number"] === "number" && typeof r["name"] === "string" && typeof r["state"] === "string"
            ? [{ number: r["number"], name: r["name"].slice(0, MAX_NAME), state: r["state"], ...(r["candidate"] === true ? { candidate: true } : {}) }]
            : [];
        })
      : [];
    // 機能の名前が入るので、本人だけが読み書きできる権限で保存する
    writeFileAtomic(cachePath(paths.stateDir, hmac), JSON.stringify({ fetchedAt: opts.now.toISOString(), tasks }), 0o600);
  } catch {
    // 通信できなければ次の機会に
  }
}

/** DeployCast の MCP サーバーが登録されているか（登録されていなければ、申告を頼んでも呼べない） */
export function mcpRegistered(paths: Paths, tool: Tool): boolean {
  const file = tool === "codex" ? paths.codexConfig : tool === "antigravity" ? join(paths.antigravityPlugin, "mcp_config.json") : paths.claudeJson;
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return false;
  }
  // 引数が [".../deploycast.mjs", "mcp"] または ["deploycast", "mcp"] の登録
  return /deploycast(?:\.mjs)?["']\s*,\s*["']mcp["']/.test(text);
}

async function hmacOf(creds: Credentials, cwd: string | null): Promise<string | null> {
  if (cwd === null) return null;
  const remote = gitState(cwd).remoteUrl;
  const normalized = remote === null ? null : normalizeRemoteUrl(remote);
  if (normalized === null || !isGitHubRepo(normalized)) return null;
  return repoHmac(creds.repoKey, normalized);
}

const STATE_LABEL: Record<string, string> = { todo: "未着手", doing: "作業中", done: "完了" };

export function contextText(tasks: readonly CachedTask[]): string {
  const lines = tasks.slice(0, MAX_TASKS).map((t) => `#${t.number} ${t.name}（${t.candidate === true ? "完了候補" : (STATE_LABEL[t.state] ?? t.state)}）`);
  return [
    "DeployCast：このリポジトリの機能の一覧です。AI のコストを機能ごとに記録するために使います。",
    "- 機能の作業を始めるときは、その機能のファイルを編集する前に、DeployCast の MCP の declare_task にその番号を渡してください。途中で別の機能に移るときも、移る前に呼んでください。作業が終わってから、まとめて呼ばないでください。",
    "- 機能を実装し終えたら、その時点で complete_task を呼んでください。declare_task と続けて呼ぶのではなく、その機能の作業が終わってから呼んでください。",
    "- 質問への回答や調査だけで、どの機能の作業でもないときは呼ばなくて構いません。呼ぶかどうかをユーザーに確認する必要はありません。",
    ...lines,
  ].join("\n");
}

export const COMPLETE_NUDGE_REASON = (features: readonly number[]) =>
  `DeployCast：このチャットで新しいコミットがありました。作業中として申告した機能（${features.map((f) => `#${f}`).join("、")}）を実装し終えていれば、complete_task を呼んでください。` +
  "まだ途中なら、何も呼ばずにそのまま終えてください。ユーザーへの確認は不要です。";

export const NUDGE_REASON =
  "DeployCast：このチャットでファイルを編集しましたが、どの機能の作業かがまだ申告されていません。" +
  "機能の一覧（分からなければ DeployCast の MCP の list_tasks）に当てはまる機能があれば declare_task を呼び、実装し終えていれば complete_task も呼んでください。" +
  "次に機能の作業をするときは、ファイルを編集する前に declare_task を呼んでください（あとからまとめて呼ぶと、どの機能にどれだけ時間を使ったかが分からなくなります）。" +
  "当てはまる機能がなければ、何も呼ばずにそのまま終えてください。ユーザーへの確認は不要です。";

export interface ProgressDeps {
  paths: Paths;
  now?: () => Date;
  env?: Record<string, string | undefined>;
}

function parseInput(stdin: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(stdin);
    return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** SessionStart：文脈に入れる JSON を返す。入れるものがなければ null */
export async function sessionContext(stdin: string, deps: ProgressDeps, tool: Tool): Promise<string | null> {
  const creds = readCredentials(deps.paths.credentials);
  const input = parseInput(stdin);
  if (creds === null || input === null || !mcpRegistered(deps.paths, tool)) return null;
  const hmac = await hmacOf(creds, typeof input["cwd"] === "string" ? input["cwd"] : null);
  if (hmac === null) return null;
  const tasks = readTaskCache(deps.paths.stateDir, hmac)?.tasks ?? [];
  if (tasks.length === 0) return null;
  if (tool === "antigravity") return contextOutput(contextText(tasks));
  return JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: contextText(tasks) } });
}

/** 着手を申告したまま、そのあとに完了の申告がない機能 */
export function openFeatures(events: readonly SessionEvent[]): number[] {
  const last = new Map<number, "declare" | "complete">();
  for (const e of events) if (e.e === "mark") last.set(e.feature, e.kind);
  return [...last.entries()].filter(([, k]) => k === "declare").map(([f]) => f);
}

/** Stop：申告漏れなら、エージェントを続けさせる JSON を返す。そうでなければ null */
export async function stopNudge(stdin: string, deps: ProgressDeps, tool: Tool): Promise<string | null> {
  const creds = readCredentials(deps.paths.credentials);
  const input = parseInput(stdin);
  if (creds === null || input === null) return null;
  const sessionId = typeof input["session_id"] === "string" ? input["session_id"] : null;
  if (sessionId === null) return null;
  const events = readEvents(deps.paths.stateDir, sessionId);
  const t = (deps.now ?? (() => new Date()))().toISOString();
  const warning = transcriptWarning(input, events, tool, deps.env ?? process.env);
  if (warning !== null) recordEvent(deps.paths.stateDir, sessionId, { e: "warn", t, kind: "transcript" });
  const nudge = input["stop_hook_active"] === true ? null : await nudgeFor(input, creds, events, sessionId, t, deps, tool);
  if (warning === null && nudge === null) return null;
  if (tool === "antigravity") return nudge === null ? null : continueOutput(nudge.reason);
  return JSON.stringify({ ...nudge, ...(warning === null ? {} : { systemMessage: warning }) });
}

export const TRANSCRIPT_WARNING =
  "DeployCast：この会話の記録が Claude Code に保存されていないため、AI の使用量と金額を記録できていません。";
export const CHILD_SESSION_HINT =
  "別の Claude Code から開いたエディタやターミナルで起動したためです。npx deploycast init をもう一度実行すると、次に起動したセッションから記録されます。";

/**
 * 会話の記録（transcript）が見つからないとき、ユーザーに1セッション1回だけ知らせる（使用量と金額が抜けるため）。
 * 記録は遅れて書かれることがあるので、2ターン目から見る。Codex は記録の場所が渡されないことがある（補助の処理）ので見ない
 */
export function transcriptWarning(
  input: Record<string, unknown>,
  events: readonly SessionEvent[],
  tool: Tool,
  env: Record<string, string | undefined>,
): string | null {
  if (tool !== "claude-code") return null;
  const path = typeof input["transcript_path"] === "string" && input["transcript_path"].length > 0 ? input["transcript_path"] : null;
  if (path === null || existsSync(path)) return null;
  if (events.filter((e) => e.e === "prompt").length < 2 || events.some((e) => e.e === "warn")) return null;
  return env["CLAUDE_CODE_CHILD_SESSION"] === "1" ? `${TRANSCRIPT_WARNING}${CHILD_SESSION_HINT}` : TRANSCRIPT_WARNING;
}

/** 申告漏れなら、エージェントを続けさせる出力。そうでなければ null */
async function nudgeFor(
  input: Record<string, unknown>,
  creds: Credentials,
  events: readonly SessionEvent[],
  sessionId: string,
  t: string,
  deps: ProgressDeps,
  tool: Tool,
): Promise<{ decision: "block"; reason: string } | null> {
  const cwd = typeof input["cwd"] === "string" ? input["cwd"] : null;
  const nudges = events.flatMap((e) => (e.e === "nudge" ? [e] : []));

  let out: { kind: "declare" | "complete"; reason: string; head?: string } | null = null;
  if (!events.some((e) => e.e === "mark")) {
    // 申告がない：ファイルを編集していれば、1チャット1回だけ着手の申告を促す（kind のない古い記録は着手の分）
    if (nudges.some((n) => (n.kind ?? "declare") === "declare") || !events.some((e) => e.e === "tool" && e.edit === true)) return null;
    out = { kind: "declare", reason: NUDGE_REASON };
  } else {
    // 着手を申告したまま完了の申告がない：チャットの開始から HEAD が進み、そのコミットでまだ聞いていなければ、完了したかを促す
    const open = openFeatures(events);
    if (open.length === 0 || cwd === null) return null;
    const head = gitState(cwd).head;
    const startHead = events.flatMap((e) => (e.e === "start" ? [e.head] : []))[0] ?? null;
    if (head === null || head === startHead || nudges.some((n) => n.kind === "complete" && n.head === head)) return null;
    out = { kind: "complete", reason: COMPLETE_NUDGE_REASON(open), head };
  }
  if (!mcpRegistered(deps.paths, tool)) return null;
  const hmac = events.flatMap((e) => (e.e === "start" && e.repoHmac !== null ? [e.repoHmac] : [])).at(-1) ?? (await hmacOf(creds, cwd));
  if (hmac == null || (readTaskCache(deps.paths.stateDir, hmac)?.tasks.length ?? 0) === 0) return null;
  recordEvent(deps.paths.stateDir, sessionId, { e: "nudge", t, kind: out.kind, ...(out.head === undefined ? {} : { head: out.head }) });
  return { decision: "block", reason: out.reason };
}
