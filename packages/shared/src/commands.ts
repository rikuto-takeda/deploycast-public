/**
 * ターンを始めたコマンドの読み方（ADR 0014）。CLI とサーバーで同じ一覧を使う。
 *
 * - 送るのは、Claude Code・Codex に最初からあるコマンドの名前だけ。自作のコマンド・スキルは名前に案件名などが入ることがあるので `custom` にする
 * - 引数は、決まった言葉ならそのまま、それ以外の文章は `text` にする（`/goal <条件>` の条件は送らない）
 */

/** Claude Code・Codex に最初からあるコマンド（2026-10-08 に公式ドキュメントで確認）。足したら一覧に加えるだけでよい */
export const BUILTIN_COMMANDS = [
  // 両方
  "clear",
  "compact",
  "exit",
  "fast",
  "feedback",
  "fork",
  "goal",
  "init",
  "logout",
  "mcp",
  "model",
  "permissions",
  "plan",
  "resume",
  "review",
  "status",
  // Claude Code
  "add-dir",
  "agents",
  "branch",
  "btw",
  "config",
  "context",
  "cost",
  "doctor",
  "effort",
  "export",
  "help",
  "hooks",
  "ide",
  "install-github-app",
  "login",
  "loop",
  "memory",
  "output-style",
  "plugin",
  "pr-comments",
  "release-notes",
  "remote-control",
  "rewind",
  "schedule",
  "security-review",
  "skills",
  "statusline",
  "tasks",
  "terminal-setup",
  "todos",
  "ultrareview",
  "usage",
  "vim",
  // Codex
  "approvals",
  "diff",
  "experimental",
  "mention",
  "new",
  "personality",
  "ps",
  "quit",
] as const;

export const COMMAND_NAMES = [...BUILTIN_COMMANDS, "custom"] as const;
export type CommandName = (typeof COMMAND_NAMES)[number];

/** 引数のうち、そのまま送ってよい決まった言葉。`text` はそれ以外の文章があったこと */
export const COMMAND_ARGS = ["on", "off", "status", "clear", "stop", "reset", "none", "cancel", "pause", "resume", "text"] as const;
export type CommandArg = (typeof COMMAND_ARGS)[number];

const BUILTIN = new Set<string>(BUILTIN_COMMANDS);
const KEYWORDS = new Set<string>(COMMAND_ARGS.filter((a) => a !== "text"));

/**
 * プロンプトの先頭のコマンドを読む。`/` で始まらなければ null。
 * 先頭の2語より後ろは見ない。プロンプトそのものは呼び出し側で捨てる
 */
export function parseCommand(prompt: string): { command: CommandName; commandArg: CommandArg | null } | null {
  if (!prompt.startsWith("/")) return null;
  const m = /^\/(\S+)(?:\s+(\S+))?/.exec(prompt.slice(0, 200));
  const name = m?.[1]?.toLowerCase();
  // "/" だけ、または "//" や "/path/to" のようなものはコマンドではない
  if (name === undefined || !/^[a-z][a-z0-9:_-]*$/.test(name)) return null;
  const arg = m?.[2]?.toLowerCase();
  return {
    command: BUILTIN.has(name) ? (name as CommandName) : "custom",
    commandArg: arg === undefined ? null : KEYWORDS.has(arg) ? (arg as CommandArg) : "text",
  };
}
