import { homedir } from "node:os";
import { join } from "node:path";

export interface Paths {
  /** ~/.config/deploycast */
  root: string;
  /** 改名前（アトイクラ）の置き場所。~/.config/atoikura。ここに記録が残っていれば引き継ぐ（ADR 0028） */
  legacyRoot: string | null;
  credentials: string;
  /** CLI の設定（やり直しの候補のプロンプトを送るか。ADR 0015） */
  config: string;
  /** セッションごとのイベントログと transcript の読み取り位置 */
  stateDir: string;
  /** 送信待ちのスナップショット */
  outboxDir: string;
  /** hooks から呼ぶ CLI 本体の置き場所（npx のキャッシュが消えても動くように） */
  binFile: string;
  logFile: string;
  claudeSettings: string;
  /** Claude Code の MCP サーバーの登録先（claude mcp add のユーザー・ローカルの登録） */
  claudeJson: string;
  /** Codex のホーム（CODEX_HOME。既定は ~/.codex）。ここがあれば Codex にも hooks を入れる */
  codexHome: string;
  /** Codex の hooks の設定ファイル */
  codexHooks: string;
  /** Codex の設定（MCP サーバーの登録先） */
  codexConfig: string;
  /** Antigravity の置き場所（~/.gemini）。ここがあれば Antigravity にもプラグインを入れる（ADR 0037） */
  geminiHome: string;
  /** DeployCast のプラグイン（hooks と MCP サーバー）の置き場所 */
  antigravityPlugin: string;
}

export function resolvePaths(env: NodeJS.ProcessEnv = process.env): Paths {
  const root = env["DEPLOYCAST_HOME"] ?? join(env["XDG_CONFIG_HOME"] ?? join(homedir(), ".config"), "deploycast");
  const claudeDir = env["CLAUDE_CONFIG_DIR"] ?? join(homedir(), ".claude");
  // CLAUDE_CONFIG_DIR を指定すると、.claude.json もその中に置かれる
  const claudeJson = env["CLAUDE_CONFIG_DIR"] !== undefined ? join(env["CLAUDE_CONFIG_DIR"], ".claude.json") : join(homedir(), ".claude.json");
  const codexHome = env["CODEX_HOME"] ?? join(homedir(), ".codex");
  const geminiHome = env["DEPLOYCAST_GEMINI_HOME"] ?? join(homedir(), ".gemini");
  // DEPLOYCAST_HOME で場所を決めたときは、ATOIKURA_HOME があるときだけ引き継ぐ
  const legacyRoot =
    env["ATOIKURA_HOME"] ?? (env["DEPLOYCAST_HOME"] === undefined ? join(env["XDG_CONFIG_HOME"] ?? join(homedir(), ".config"), "atoikura") : null);
  return {
    root,
    legacyRoot,
    credentials: join(root, "credentials.json"),
    config: join(root, "config.json"),
    stateDir: join(root, "state"),
    outboxDir: join(root, "outbox"),
    binFile: join(root, "bin", "deploycast.mjs"),
    logFile: join(root, "deploycast.log"),
    claudeSettings: join(claudeDir, "settings.json"),
    claudeJson,
    codexHome,
    codexHooks: join(codexHome, "hooks.json"),
    codexConfig: join(codexHome, "config.toml"),
    geminiHome,
    antigravityPlugin: join(geminiHome, "config", "plugins", "deploycast"),
  };
}

export const DEFAULT_API_URL = "https://api.deploycast.jp";
