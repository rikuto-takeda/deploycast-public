/**
 * Antigravity（agy・Antigravity 2.0・Antigravity IDE）に固有のこと（要件 §4.1.5a、ADR 0037）。
 *
 * - hooks の入力（camelCase）を、Claude Code の形（snake_case）に読み替える。hook.ts と progress.ts はその形だけを見る
 * - プラグイン（~/.gemini/config/plugins/deploycast/）の中身を作る
 * - 会話の記録の場所と、ツールの版を探す
 *
 * hooks の入力のうち、本文が入る項目（toolCall.args、result）は読まない。
 * 例外：DeployCast の MCP の申告（call_mcp_tool）だけ、機能の番号を読む（ADR 0019）。
 * lastUserInput は、Claude Code の UserPromptSubmit の prompt と同じ扱い（先頭のコマンド名と、やり直しの候補の判定だけ）
 */
import { createHash } from "node:crypto";
import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/** Antigravity の hooks で使うイベント（2026-12-15 に、同梱の hooks.md と実際の入力で確認） */
export const ANTIGRAVITY_HOOK_EVENTS = ["SessionStart", "PreInvocation", "PreToolUse", "PostToolUse", "Stop"] as const;

export interface NormalizedHook {
  /** hook.ts の扱うイベント名（PreInvocation は UserPromptSubmit に、失敗した PostToolUse は PostToolUseFailure にする） */
  event: string;
  input: Record<string, unknown>;
}

function str(input: Record<string, unknown>, key: string): string | null {
  const v = input[key];
  return typeof v === "string" && v.length > 0 ? v : null;
}

function obj(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/**
 * 親の会話の記録の場所。サブエージェントの hook には、サブエージェント自身の記録の場所が渡るので、
 * `brain/<会話ID>/` を親の会話の ID に置き換える
 */
export function rootTranscriptPath(transcriptPath: string | null, conversationId: string, rootId: string): string | null {
  if (transcriptPath === null || conversationId === rootId) return transcriptPath;
  const marker = `${join("brain", conversationId)}/`;
  const i = transcriptPath.indexOf(marker);
  return i < 0 ? null : `${transcriptPath.slice(0, i)}${join("brain", rootId)}/${transcriptPath.slice(i + marker.length)}`;
}

/** 手元で比べるだけのプロンプトの短いハッシュ（送らない。イベントログに本文を書かないため） */
export function promptHash(prompt: string): string {
  return createHash("sha256").update(prompt).digest("hex").slice(0, 16);
}

/**
 * hooks の入力を、hook.ts の形に読み替える。記録しないイベント（2回目以降のモデルの呼び出しなど）は null。
 * セッションは rootConversationId（サブエージェントなら親の会話）。サブエージェントの分は、ツールの呼び出しだけを親に数える
 */
export function normalizeAntigravity(event: string, input: Record<string, unknown>): NormalizedHook | null {
  const conversationId = str(input, "conversationId");
  if (conversationId === null) return null;
  const rootId = str(input, "rootConversationId") ?? conversationId;
  const sub = rootId !== conversationId;
  const base: Record<string, unknown> = {
    session_id: rootId,
    transcript_path: rootTranscriptPath(str(input, "transcriptPath"), conversationId, rootId),
    cwd: str(input, "cwd") ?? (Array.isArray(input["workspacePaths"]) && typeof input["workspacePaths"][0] === "string" ? input["workspacePaths"][0] : null),
    model: str(input, "modelName"),
  };
  switch (event) {
    case "SessionStart":
      return sub ? null : { event, input: { ...base, source: null } };
    case "PreInvocation":
      // ユーザーのプロンプトの最初のモデルの呼び出しだけ。ツールの結果を受けたあとの呼び出しは数えない
      if (sub || input["invocationNum"] !== 0) return null;
      return { event: "UserPromptSubmit", input: { ...base, prompt: str(input, "lastUserInput") ?? "" } };
    case "PreToolUse":
      return { event, input: base };
    case "PostToolUse": {
      const call = obj(input["toolCall"]);
      const tool = toolIdentity(call);
      const failed = typeof input["error"] === "string" && input["error"].length > 0;
      return { event: failed ? "PostToolUseFailure" : "PostToolUse", input: { ...base, tool_name: tool.name, tool_input: tool.input } };
    }
    case "Stop":
      if (sub) return null;
      return { event, input: { ...base, stop_hook_active: input["continuationActive"] === true } };
    default:
      return null;
  }
}

/**
 * ツールの名前。MCP のツールは `call_mcp_tool` の引数（ServerName・ToolName）から、Claude Code と同じ `mcp__<サーバー>__<ツール>` にする。
 * 引数を読むのは DeployCast の申告（declare_task / complete_task）のときだけ。ほかのツールの引数は返さない
 */
function toolIdentity(call: Record<string, unknown> | null): { name: string | null; input: unknown } {
  const name = call === null ? null : str(call, "name");
  if (name !== "call_mcp_tool") return { name, input: undefined };
  const args = obj(call?.["args"]);
  const server = args === null ? null : (str(args, "ServerName") ?? str(args, "serverName"));
  const toolName = args === null ? null : (str(args, "ToolName") ?? str(args, "toolName"));
  if (server === null || toolName === null) return { name, input: undefined };
  const mcpName = `mcp__${server}__${toolName}`;
  if (!/deploycast/i.test(server) || !/^(declare_task|complete_task)$/.test(toolName)) return { name: mcpName, input: undefined };
  const raw = args?.["Arguments"] ?? args?.["arguments"];
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = undefined;
    }
  }
  return { name: mcpName, input: parsed };
}

/** DeployCast の hook が Antigravity に返す出力（厳密な JSON として読まれる）。PreToolUse は何も返さない（許可の判断をしない） */
export function defaultOutput(event: string): string | null {
  if (event === "PreToolUse") return null;
  if (event === "Stop") return JSON.stringify({ decision: "" });
  return "{}";
}

/** SessionStart で、機能の一覧をエージェントの文脈に入れる出力 */
export function contextOutput(text: string): string {
  return JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: text } }] });
}

/** Stop で、エージェントにもう1ターン続けさせる出力 */
export function continueOutput(reason: string): string {
  return JSON.stringify({ decision: "continue", reason });
}

/** プラグインの hooks.json。hook はすべて待たれるので、時間の上限を短くする */
export function pluginHooks(command: (event: string) => string): Record<string, unknown> {
  const handler = (event: string) => ({ type: "command", command: command(event), timeout: 10 });
  return {
    deploycast: {
      SessionStart: [handler("SessionStart")],
      PreInvocation: [handler("PreInvocation")],
      PreToolUse: [{ matcher: "*", hooks: [handler("PreToolUse")] }],
      PostToolUse: [{ matcher: "*", hooks: [handler("PostToolUse")] }],
      Stop: [handler("Stop")],
    },
  };
}

/** プラグインの mcp_config.json。Antigravity から見える名前は deploycast_deploycast になる */
export function pluginMcpConfig(nodePath: string, binFile: string): Record<string, unknown> {
  return { mcpServers: { deploycast: { command: nodePath, args: [binFile, "mcp"] } } };
}

export const PLUGIN_MANIFEST = { name: "DeployCast" } as const;

/** 製品ごとのフォルダ（~/.gemini/<製品>）。会話の記録はこの下の brain/<会話ID>/ にある */
const PRODUCTS: readonly [dir: string, label: string][] = [
  ["antigravity-cli", "cli"],
  ["antigravity", "desktop"],
  ["antigravity-ide", "ide"],
];

/** 会話の記録の場所から、製品のフォルダ（~/.gemini/antigravity-cli など）を出す */
function productDir(transcriptPath: string): string | null {
  const i = transcriptPath.lastIndexOf(`/brain/`);
  return i < 0 ? null : transcriptPath.slice(0, i);
}

/**
 * ツールの版。会話の記録にはないので、製品のフォルダの cli.log の `version: x.y.z` を読む（先頭の 64KB だけ）。
 * 製品を前に付ける（例：`cli 1.5.28`）。読めなければ null
 */
export function antigravityVersion(transcriptPath: string): string | null {
  const dir = productDir(transcriptPath);
  if (dir === null) return null;
  // Orca などがデータの置き場所を分けて動かす agy（ACP サーバー）は、製品のフォルダ名が決まっていない。版は log/ の中にある
  const known = PRODUCTS.find(([d]) => d === basename(dir))?.[1];
  const label = known ?? "acp";
  for (const file of [join(dir, "cli.log"), ...newestLogs(join(dir, "log"))]) {
    const v = /version:\s*(\d+\.\d+\.\d+[0-9A-Za-z.+-]*)/.exec(head(file))?.[1];
    if (v !== undefined) return `${label} ${v.slice(0, 40)}`;
  }
  return null;
}

/** ファイルの先頭 64KB（読めなければ空） */
function head(file: string): string {
  try {
    const fd = openSync(file, "r");
    try {
      const buf = Buffer.alloc(64 * 1024);
      return buf.subarray(0, readSync(fd, buf, 0, buf.length, 0)).toString("utf8");
    } finally {
      closeSync(fd);
    }
  } catch {
    return "";
  }
}

/** フォルダの中の .log を新しい順に（最大3つ） */
function newestLogs(dir: string): string[] {
  try {
    return readdirSync(dir)
      .filter((n) => n.endsWith(".log"))
      .map((n) => ({ p: join(dir, n), t: statSync(join(dir, n)).mtimeMs }))
      .sort((a, b) => b.t - a.t)
      .slice(0, 3)
      .map((x) => x.p);
  } catch {
    return [];
  }
}

/** サブエージェントの会話の記録（親の `.system_generated/subagents/*.json` の conversationId から） */
export function subagentTranscripts(transcriptPath: string): string[] {
  const logs = dirname(transcriptPath);
  const generated = dirname(logs);
  const brain = dirname(dirname(generated));
  const file = basename(transcriptPath);
  const out: string[] = [];
  let names: string[];
  try {
    names = readdirSync(join(generated, "subagents")).sort();
  } catch {
    return out;
  }
  for (const n of names) {
    if (!n.endsWith(".json")) continue;
    try {
      const id = (JSON.parse(readFileSync(join(generated, "subagents", n), "utf8")) as { conversationId?: unknown }).conversationId;
      if (typeof id !== "string" || !/^[0-9A-Za-z-]{1,100}$/.test(id)) continue;
      out.push(join(brain, id, ".system_generated", "logs", file));
    } catch {
      // 読めないものは飛ばす
    }
  }
  return out;
}

/** 送り直しのために、会話の ID から会話の記録を探す（~/.gemini/<製品>/brain/<ID>/…/transcript_full.jsonl） */
export function findAntigravityTranscript(geminiHome: string, conversationId: string): string | null {
  if (!/^[0-9A-Za-z-]{1,100}$/.test(conversationId)) return null;
  for (const [dir] of PRODUCTS) {
    const p = join(geminiHome, dir, "brain", conversationId, ".system_generated", "logs", "transcript_full.jsonl");
    try {
      if (statSync(p).isFile()) return p;
    } catch {
      // この製品の会話ではない
    }
  }
  return null;
}
