import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ingestRequestSchema } from "@deploycast/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { writeCredentials } from "../src/credentials.ts";
import { runHook, runSendJob, type SendJob } from "../src/hook.ts";
import type { Paths } from "../src/paths.ts";
import { addHooks, removeHooks } from "../src/settings.ts";
import { recordEvent } from "../src/session.ts";
import { emptyCursor, readTranscript } from "../src/transcript.ts";
import { tempDir, tempPaths } from "./helpers.ts";

/** Codex の rollout の行（本文入り） */
const line = (type: string, payload: unknown, timestamp = "2026-10-08T10:01:00.000Z") => JSON.stringify({ timestamp, type, payload });
const tokenCount = (input: number, cached: number, output: number, reasoning: number, timestamp?: string) =>
  line(
    "event_msg",
    {
      type: "token_count",
      info: {
        total_token_usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output, reasoning_output_tokens: reasoning, total_tokens: input + output },
        last_token_usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output, reasoning_output_tokens: reasoning, total_tokens: input + output },
        model_context_window: 272000,
      },
    },
    timestamp,
  );

function rollout(lines: string[]): string {
  const path = join(tempDir(), "rollout-2026-10-08T10-00-00-abc.jsonl");
  writeFileSync(path, `${lines.join("\n")}\n`);
  return path;
}

describe("reading Codex rollouts", () => {
  it("counts token_count events per model, skipping duplicates and rate-limit pings, without content", () => {
    const path = rollout([
      line("session_meta", { id: "s", cwd: "/x", cli_version: "0.130.0", instructions: "SECRET-INSTRUCTIONS" }),
      line("event_msg", { type: "token_count", info: null, rate_limits: {} }),
      line("turn_context", { model: "gpt-6.1-sol", cwd: "/x" }),
      line("response_item", { type: "message", content: [{ type: "input_text", text: "SECRET-PROMPT" }] }),
      tokenCount(10_000, 8_000, 500, 200),
      tokenCount(10_000, 8_000, 500, 200), // 同じ info の繰り返し
      line("turn_context", { model: "gpt-6-luna" }),
      tokenCount(3_000, 0, 100, 0),
    ]);
    const cursor = emptyCursor();
    readTranscript(path, cursor, [], "codex");
    expect(cursor.toolVersion).toBe("0.130.0");
    expect(Object.values(cursor.usage)).toEqual([
      expect.objectContaining({ modelId: "gpt-6.1-sol", inputTokens: 2_000, cacheReadTokens: 8_000, outputTokens: 500, thinkingTokens: 200, requests: 1 }),
      expect.objectContaining({ modelId: "gpt-6-luna", inputTokens: 3_000, cacheReadTokens: 0, outputTokens: 100, requests: 1 }),
    ]);
    expect(JSON.stringify(cursor)).not.toContain("SECRET");
  });

  it("reads plan mode, fast tier and goal per turn, without the goal text", () => {
    const at = (m: number) => `2026-10-08T10:${String(m).padStart(2, "0")}:30.000Z`;
    const settings = (tier: string) => line("event_msg", { type: "thread_settings_applied", thread_settings: { model: "gpt-6.1-sol", service_tier: tier } }, at(0));
    const goal = (status: string, m: number) =>
      line("event_msg", { type: "thread_goal_updated", goal: { objective: "SECRET-GOAL-OBJECTIVE", status, tokensUsed: 0, timeUsedSeconds: 0 } }, at(m));
    const ctx = (mode: string, m: number) => line("turn_context", { model: "gpt-6.1-sol", collaboration_mode: { mode, settings: { developer_instructions: "SECRET" } } }, at(m));
    const path = rollout([
      settings("default"),
      ctx("plan", 1),
      tokenCount(100, 0, 10, 0, at(1)),
      settings("fast"),
      ctx("default", 2),
      tokenCount(200, 0, 10, 0, at(2)),
      goal("active", 3),
      ctx("default", 3),
      tokenCount(300, 0, 10, 0, at(3)),
      goal("complete", 4),
      ctx("default", 4),
    ]);
    const cursor = emptyCursor();
    const starts = [1, 2, 3, 4].map((m) => `2026-10-08T10:${String(m).padStart(2, "0")}:00.000Z`);
    readTranscript(path, cursor, starts, "codex");
    expect(cursor.turnModes).toEqual({
      "0": { planMode: true, goalActive: false },
      "1": { planMode: false, goalActive: false },
      "2": { planMode: false, goalActive: true },
      "3": { planMode: false, goalActive: false },
    });
    expect([0, 1, 2].map((i) => cursor.turnUsage[String(i)]?.fastRequests)).toEqual([0, 1, 1]);
    // 単価の判定には使わない
    expect(Object.values(cursor.usage).every((u) => u.speed === "standard")).toBe(true);
    expect(JSON.stringify(cursor)).not.toContain("SECRET");
  });

  it("reads only new lines next time", () => {
    const path = rollout([line("turn_context", { model: "gpt-6.1-sol" }), tokenCount(100, 0, 10, 0)]);
    const cursor = emptyCursor();
    readTranscript(path, cursor, [], "codex");
    writeFileSync(path, `${readFileSync(path, "utf8")}${tokenCount(200, 0, 20, 0)}\n`);
    readTranscript(path, cursor, [], "codex");
    expect(Object.values(cursor.usage)[0]).toMatchObject({ inputTokens: 300, outputTokens: 30, requests: 2 });
  });

  it("treats compressed logs as unreadable instead of zero", () => {
    const cursor = emptyCursor();
    readTranscript(join(tempDir(), "rollout.jsonl.zst"), cursor, [], "codex");
    expect(cursor.unrecognized).toBe(1);
  });
});

describe("Codex hooks settings", () => {
  it("registers async hooks marked for Codex, with short timeouts where Codex always waits", () => {
    const s = addHooks({ hooks: { Stop: [{ hooks: [{ type: "command", command: "other-tool" }] }] } }, "/bin/deploycast.mjs", "codex");
    const hooks = s["hooks"] as Record<string, { hooks: Record<string, unknown>[] }[]>;
    expect(Object.keys(hooks).sort()).toEqual(["Interrupt", "PermissionRequest", "PostToolUse", "PreCompact", "PreToolUse", "SessionEnd", "SessionStart", "Stop", "UserPromptSubmit"]);
    expect(hooks["Stop"]?.[0]?.hooks[0]?.["command"]).toBe("other-tool"); // ほかの hooks は残す
    expect(hooks["Stop"]?.[1]?.hooks[0]).toEqual({ type: "command", command: 'node "/bin/deploycast.mjs" hook Stop --tool codex', async: true });
    expect(hooks["SessionEnd"]?.[0]?.hooks[0]).toEqual({ type: "command", command: 'node "/bin/deploycast.mjs" hook SessionEnd --tool codex', timeout: 3 });
    expect(removeHooks(s)).toEqual({ hooks: { Stop: [{ hooks: [{ type: "command", command: "other-tool" }] }] } });
  });
});

describe("Codex session end to end", () => {
  let paths: Paths;
  beforeEach(() => {
    paths = tempPaths();
    writeCredentials(paths.credentials, { apiKey: "dc_test", repoKey: "k", apiUrl: "http://localhost:8787" });
  });

  it("never points tests at the real home directories", () => {
    for (const p of [paths.claudeSettings, paths.codexHooks, paths.codexHome]) expect(p.startsWith(homedir() + "/.")).toBe(false);
  });

  it("sends a codex snapshot with interrupted turns and prints nothing", async () => {
    const cwd = tempDir();
    const transcript = rollout([line("turn_context", { model: "gpt-6.1-sol" }), tokenCount(5_000, 4_000, 300, 100, "2026-10-08T10:02:30.000Z")]);
    const sent: unknown[] = [];
    const fetch = (async (_u: unknown, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body)));
      return new Response(null, { status: 202 });
    }) as typeof globalThis.fetch;
    let clock = Date.parse("2026-10-08T10:00:00Z");
    const hook = async (event: string, extra: Record<string, unknown> = {}) => {
      clock += 60_000;
      await runHook(event, JSON.stringify({ session_id: "codex-1", transcript_path: transcript, cwd, model: "gpt-6.1-sol", ...extra }), { paths, now: () => new Date(clock), fetch }, "codex");
    };
    const out: string[] = [];
    const write = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: string) => (out.push(String(chunk)), true)) as typeof process.stdout.write;
    try {
      await hook("SessionStart", { source: "startup" });
      await hook("UserPromptSubmit", { prompt: "SECRET-PROMPT", permission_mode: "default" });
      await hook("Interrupt");
      await hook("UserPromptSubmit", { prompt: "again" });
      await hook("Stop");
    } finally {
      process.stdout.write = write;
    }
    expect(out).toEqual([]); // Codex は出力を文脈に足すので、何も出さない
    const req = ingestRequestSchema.parse(sent.at(-1));
    const s = req.sessions[0]!;
    expect(s.toolName).toBe("codex");
    expect(s.usage[0]).toMatchObject({ modelId: "gpt-6.1-sol", inputTokens: 1_000, cacheReadTokens: 4_000, outputTokens: 300 });
    expect(s.turns.map((t) => t.interrupted)).toEqual([true, false]);
    expect(JSON.stringify(sent)).not.toContain("SECRET");
    expect(existsSync(paths.outboxDir)).toBe(true);
  });

  it("leaves sending to a detached process when one is given", async () => {
    const jobs: SendJob[] = [];
    const sent: unknown[] = [];
    const fetch = (async (_u: unknown, init?: RequestInit) => (sent.push(init?.body), new Response(null, { status: 202 }))) as typeof globalThis.fetch;
    const input = JSON.stringify({ session_id: "codex-2", transcript_path: "/x/rollout.jsonl", cwd: "/x" });
    await runHook("Stop", input, { paths, fetch, detach: (j) => jobs.push(j) }, "codex");
    await runHook("SessionEnd", input, { paths, fetch, detach: (j) => jobs.push(j) }, "codex");
    expect(jobs).toEqual([
      { ctx: { sessionId: "codex-2", transcriptPath: "/x/rollout.jsonl", cwd: "/x", tool: "codex" } },
      { ctx: { sessionId: "codex-2", transcriptPath: "/x/rollout.jsonl", cwd: "/x", tool: "codex" } },
    ]);
    expect(sent).toEqual([]);
  });

  it("resends a session whose send was cut off, using the repository of the Claude Code session it ran for", async () => {
    const parent = "2e169d1c-5e7e-4927-bf57-1c3bdefc3ffa";
    const id = "01a17682-37ca-7a02-9b22-d0d598747fd4";
    const scratch = `/private/tmp/claude-501/-Users-u-proj/${parent}/scratchpad/codex-a`;
    const dir = join(paths.codexHome, "sessions", "2026", "10", "08");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, `rollout-2026-10-08T10-00-00-${id}.jsonl`),
      `${[line("session_meta", { id, cwd: scratch }), line("turn_context", { model: "gpt-6.1-sol" }), tokenCount(5_000, 4_000, 300, 100, "2026-10-08T10:02:30.000Z")].join("\n")}\n`,
    );
    recordEvent(paths.stateDir, parent, { e: "start", t: "2026-10-08T09:00:00.000Z", source: "startup", model: "claude-opus-5-5", head: null, repoHmac: "a".repeat(64) });
    recordEvent(paths.stateDir, id, { e: "start", t: "2026-10-08T10:00:00.000Z", source: "startup", model: "gpt-6.1-sol", head: null, repoHmac: null });
    recordEvent(paths.stateDir, id, { e: "prompt", t: "2026-10-08T10:01:00.000Z", mode: null, cmd: null, arg: null, chk: "none", br: null, hd: null });
    recordEvent(paths.stateDir, id, { e: "stop", t: "2026-10-08T10:03:00.000Z" });
    // hook が打ち切られて残ったロック
    const lock = join(paths.stateDir, `${id}.lock`);
    mkdirSync(lock);
    utimesSync(lock, new Date("2026-10-08T10:03:00Z"), new Date("2026-10-08T10:03:00Z"));

    const sent: unknown[] = [];
    const fetch = (async (_u: unknown, init?: RequestInit) => (sent.push(JSON.parse(String(init?.body))), new Response(null, { status: 202 }))) as typeof globalThis.fetch;
    // 送り直すのは別のセッションの分なので、このプロセスの起動元（環境変数）は使わない。記録のないセッションの仕事は送らない
    recordEvent(paths.stateDir, "elsewhere", { e: "start", t: "2026-10-08T09:00:00.000Z", source: "startup", model: "claude-opus-5-5", head: null, repoHmac: "b".repeat(64) });
    await runSendJob({ ctx: { sessionId: "other", transcriptPath: null, cwd: null, tool: "claude-code" } }, { paths, now: () => new Date("2026-10-09T00:00:00Z"), fetch, env: { CLAUDE_CODE_SESSION_ID: "elsewhere" } });

    const s = sent.flatMap((b) => ingestRequestSchema.parse(b).sessions).find((x) => x.sessionId === id);
    expect(s).toMatchObject({ toolName: "codex", repoHmac: "a".repeat(64) });
    expect(s?.usage[0]).toMatchObject({ modelId: "gpt-6.1-sol", outputTokens: 300 });
    expect(existsSync(lock)).toBe(false);
    expect(sent.flatMap((b) => ingestRequestSchema.parse(b).sessions).map((x) => x.sessionId)).not.toContain("other");
  });
});
