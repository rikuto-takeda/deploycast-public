/**
 * ~/.claude/settings.json（Claude Code）と ~/.codex/hooks.json（Codex）への hooks の追加・削除。形式は同じ。
 * Claude Code には、会話の記録を必ず保存させる環境変数も入れる（PERSIST_ENV）
 * - ユーザーの既存の設定（他の hooks を含む）は変えない
 * - 何度実行しても同じ結果になる（DeployCast の hooks は一度消してから入れ直す）
 * - 書き換える前にバックアップを取る
 */
import { copyFileSync, existsSync, readFileSync } from "node:fs";
import { writeFileAtomic } from "./fs-util.ts";
import { CODEX_HOOK_EVENTS, HOOK_EVENTS, type Tool } from "./hook.ts";

type Json = Record<string, unknown>;

interface HookHandler {
  type: string;
  command?: string;
  [key: string]: unknown;
}

interface MatcherGroup {
  matcher?: string;
  hooks: HookHandler[];
  [key: string]: unknown;
}

/** DeployCast の hook かどうかは、コマンドの目印で見分ける。前の名前（atoikura）の hook も、入れ直すときに取り除く */
const MARKERS = ["deploycast.mjs\" hook ", "atoikura.mjs\" hook "];

/** node は名前で呼ぶ（Claude Code・Codex）。Antigravity のアプリは PATH を引き継がないことがあるので、node の場所を渡す（ADR 0037） */
export function hookCommand(binFile: string, event: string, tool: Tool = "claude-code", flag?: "--context" | "--nudge", nodePath?: string): string {
  const quote = (p: string) => `"${p.replace(/"/g, '\\"')}"`;
  const node = nodePath === undefined ? "node" : quote(nodePath);
  return `${node} ${quote(binFile)} hook ${event}${tool === "claude-code" ? "" : ` --tool ${tool}`}${flag === undefined ? "" : ` ${flag}`}`;
}

/** エージェントに出力を渡すので待つ hook（ADR 0019）。手元のファイルだけを見るので速い */
const PROGRESS_HOOKS = [
  { event: "SessionStart", flag: "--context" },
  { event: "Stop", flag: "--nudge" },
] as const;

/**
 * Claude Code は、別の Claude Code から開いたエディタやターミナルで起動すると（環境変数 CLAUDE_CODE_CHILD_SESSION を引き継ぐ）、
 * 会話の記録（transcript）を保存しない。使用量はそこから読むので、保存させる（v2.1.308 で確認。2026-10-22）
 */
const PERSIST_ENV = "CLAUDE_CODE_FORCE_SESSION_PERSISTENCE";

function isOurs(handler: HookHandler): boolean {
  const command = handler.command;
  return typeof command === "string" && MARKERS.some((m) => command.includes(m));
}

function asGroups(v: unknown): MatcherGroup[] {
  if (!Array.isArray(v)) return [];
  return v.filter(
    (g): g is MatcherGroup => typeof g === "object" && g !== null && Array.isArray((g as MatcherGroup).hooks),
  );
}

/** DeployCast の hooks を取り除いた設定を返す。空になったグループ・イベントも消す */
export function removeHooks(settings: Json): Json {
  const hooks = settings["hooks"];
  if (typeof hooks !== "object" || hooks === null || Array.isArray(hooks)) return settings;
  const next: Json = {};
  for (const [event, value] of Object.entries(hooks as Json)) {
    if (!Array.isArray(value)) {
      next[event] = value;
      continue;
    }
    const groups = value
      .map((g: unknown) => {
        if (typeof g !== "object" || g === null || !Array.isArray((g as MatcherGroup).hooks)) return g;
        const group = g as MatcherGroup;
        return { ...group, hooks: group.hooks.filter((h) => !isOurs(h)) };
      })
      .filter((g: unknown) => !(typeof g === "object" && g !== null && (g as MatcherGroup).hooks?.length === 0));
    if (groups.length > 0) next[event] = groups;
  }
  const result: Json = { ...settings, hooks: next };
  if (Object.keys(next).length === 0) delete result["hooks"];
  return removePersistEnv(result);
}

/** DeployCast が入れた値（"1"）のときだけ消す。ほかの値はユーザーが決めたものなので残す */
function removePersistEnv(settings: Json): Json {
  const env = settings["env"];
  if (typeof env !== "object" || env === null || Array.isArray(env) || (env as Json)[PERSIST_ENV] !== "1") return settings;
  const { [PERSIST_ENV]: _, ...rest } = env as Json;
  const result: Json = { ...settings, env: rest };
  if (Object.keys(rest).length === 0) delete result["env"];
  return result;
}

/** すでに値があれば（ユーザーが決めたもの）変えない */
function addPersistEnv(settings: Json, original: Json): Json {
  const env = original["env"];
  const current = typeof env === "object" && env !== null && !Array.isArray(env) ? (env as Json) : {};
  if (PERSIST_ENV in current) return { ...settings, env: current };
  return { ...settings, env: { ...current, [PERSIST_ENV]: "1" } };
}

/** DeployCast の hooks を（入れ直して）追加した設定を返す */
export function addHooks(settings: Json, binFile: string, tool: Tool = "claude-code"): Json {
  const base = removeHooks(settings);
  const hooks: Json = { ...((base["hooks"] as Json | undefined) ?? {}) };
  for (const event of tool === "codex" ? CODEX_HOOK_EVENTS : HOOK_EVENTS) {
    // Codex の SessionEnd・Interrupt は常に待つ（async にできない）ので、時間の上限を短くする（最大3秒）
    const handler: HookHandler =
      tool === "codex" && (event === "SessionEnd" || event === "Interrupt")
        ? { type: "command", command: hookCommand(binFile, event, tool), timeout: 3 }
        : { type: "command", command: hookCommand(binFile, event, tool), async: true };
    const ours: MatcherGroup = { hooks: [handler] };
    hooks[event] = [...asGroups(hooks[event]), ours];
  }
  for (const p of PROGRESS_HOOKS) {
    const ours: MatcherGroup = { hooks: [{ type: "command", command: hookCommand(binFile, p.event, tool, p.flag), timeout: 5 }] };
    hooks[p.event] = [...asGroups(hooks[p.event]), ours];
  }
  return tool === "codex" ? { ...base, hooks } : addPersistEnv({ ...base, hooks }, settings);
}

export function readSettings(path: string): Json {
  if (!existsSync(path)) return {};
  const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error(`${path} is not a JSON object`);
  }
  return raw as Json;
}

/** バックアップを取ってから書き込む。バックアップのパスを返す（元ファイルがなければ null） */
export function writeSettings(path: string, settings: Json, now: Date): string | null {
  let backup: string | null = null;
  if (existsSync(path)) {
    backup = `${path}.deploycast-backup-${now.toISOString().replace(/[:.]/g, "-")}`;
    copyFileSync(path, backup);
  }
  writeFileAtomic(path, `${JSON.stringify(settings, null, 2)}\n`, 0o644);
  return backup;
}
