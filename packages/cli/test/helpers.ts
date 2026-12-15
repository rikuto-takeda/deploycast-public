import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolvePaths, type Paths } from "../src/paths.ts";

export function tempDir(prefix = "deploycast-test-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function tempPaths(): Paths {
  const root = tempDir();
  // 本物の ~/.claude・~/.codex・~/.gemini を書き換えないように、どれもテスト用の場所にする
  return resolvePaths({
    DEPLOYCAST_HOME: join(root, "deploycast"),
    CLAUDE_CONFIG_DIR: join(root, "claude"),
    CODEX_HOME: join(root, "codex"),
    DEPLOYCAST_GEMINI_HOME: join(root, "gemini"),
  });
}

/** transcript の assistant 行（本文入り）を作る */
export function assistantLine(opts: {
  id: string;
  model?: string;
  input?: number;
  output?: number;
  cacheRead?: number;
  write5m?: number;
  write1h?: number;
  thinking?: number;
  speed?: string;
  version?: string;
  text?: string;
  /** 行の timestamp（ターンへの割り当てに使う） */
  at?: string;
}): string {
  return JSON.stringify({
    type: "assistant",
    version: opts.version ?? "2.1.290",
    sessionId: "s-1",
    timestamp: opts.at ?? "2026-10-06T10:00:00Z",
    message: {
      id: opts.id,
      model: opts.model ?? "claude-opus-5-5",
      content: [{ type: "text", text: opts.text ?? "SECRET-ASSISTANT-TEXT" }],
      usage: {
        input_tokens: opts.input ?? 10,
        output_tokens: opts.output ?? 5,
        cache_read_input_tokens: opts.cacheRead ?? 100,
        cache_creation_input_tokens: (opts.write5m ?? 0) + (opts.write1h ?? 0),
        cache_creation: { ephemeral_5m_input_tokens: opts.write5m ?? 0, ephemeral_1h_input_tokens: opts.write1h ?? 0 },
        output_tokens_details: opts.thinking === undefined ? undefined : { thinking_tokens: opts.thinking },
        speed: opts.speed ?? "standard",
        inference_geo: "global",
        service_tier: "standard",
      },
    },
  });
}

export function userLine(text = "SECRET-USER-PROMPT"): string {
  return JSON.stringify({ type: "user", version: "2.1.290", message: { role: "user", content: text } });
}
