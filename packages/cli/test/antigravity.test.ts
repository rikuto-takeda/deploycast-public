import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { costMicroUsd, geminiEffort, ingestRequestSchema, normalizeModelId } from "@deploycast/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { antigravityVersion, normalizeAntigravity, rootTranscriptPath } from "../src/antigravity.ts";
import { writeCredentials } from "../src/credentials.ts";
import { runHook, runSendJob, type SendJob } from "../src/hook.ts";
import { antigravityPluginFiles, installAntigravityPlugin, removeAntigravityPlugin } from "../src/init.ts";
import type { Paths } from "../src/paths.ts";
import { isEditTool, markFromTool } from "../src/progress.ts";
import { readEvents, recordEvent } from "../src/session.ts";
import { emptyCursor, readTranscript } from "../src/transcript.ts";
import { tempDir, tempPaths } from "./helpers.ts";

const ROOT = "11111111-1111-4111-8111-111111111111";
const SUB = "22222222-2222-4222-8222-222222222222";

/** Antigravity の会話の記録を ~/.gemini/antigravity-cli/brain/<ID>/ の形で作る */
function brain(gemini: string, id: string, rows: unknown[]): string {
  const logs = join(gemini, "antigravity-cli", "brain", id, ".system_generated", "logs");
  mkdirSync(logs, { recursive: true });
  const path = join(logs, "transcript_full.jsonl");
  writeFileSync(path, `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`);
  return path;
}

const at = (m: number, s = 0) => `2026-12-15T10:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}Z`;
const userInput = (step: number, m: number) => ({ step_index: step, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", created_at: at(m), content: "SECRET-PROMPT" });
const planner = (step: number, m: number, model: string, input: number, cache: number, output: number) => ({
  step_index: step,
  source: "MODEL",
  type: "PLANNER_RESPONSE",
  status: "DONE",
  created_at: at(m, 30),
  model,
  input_tokens: input,
  cache_read_tokens: cache,
  output_tokens: output,
  thinking: "SECRET-THINKING",
  tool_calls: [{ name: "run_command", args: { CommandLine: "SECRET-COMMAND" } }],
});

describe("Antigravity hooks input", () => {
  const common = { conversationId: ROOT, rootConversationId: ROOT, cwd: "/w", modelName: "gemini-4-neon-medium", lastUserInput: "SECRET-PROMPT", transcriptPath: `/h/.gemini/antigravity-cli/brain/${ROOT}/.system_generated/logs/transcript_full.jsonl` };

  it("maps the first model call of a prompt to a prompt, and ignores the follow-up calls", () => {
    expect(normalizeAntigravity("PreInvocation", { ...common, invocationNum: 0 })).toEqual({
      event: "UserPromptSubmit",
      input: { session_id: ROOT, transcript_path: common.transcriptPath, cwd: "/w", model: "gemini-4-neon-medium", prompt: "SECRET-PROMPT" },
    });
    expect(normalizeAntigravity("PreInvocation", { ...common, invocationNum: 1 })).toBeNull();
    expect(normalizeAntigravity("PostInvocation", common)).toBeNull();
  });

  it("counts a subagent's tools in the parent session, but not its prompts, start or stop", () => {
    const sub = { ...common, conversationId: SUB, transcriptPath: `/h/.gemini/antigravity-cli/brain/${SUB}/.system_generated/logs/transcript_full.jsonl` };
    expect(normalizeAntigravity("PreToolUse", sub)?.input).toMatchObject({ session_id: ROOT, transcript_path: common.transcriptPath });
    for (const event of ["SessionStart", "Stop"]) expect(normalizeAntigravity(event, sub)).toBeNull();
    expect(normalizeAntigravity("PreInvocation", { ...sub, invocationNum: 0 })).toBeNull();
    expect(rootTranscriptPath("/x/brain/a/logs/t.jsonl", "b", "c")).toBeNull();
  });

  it("reads only the tool name, the failure, and DeployCast's own MCP declarations", () => {
    const post = (toolCall: unknown, error = "") => normalizeAntigravity("PostToolUse", { ...common, toolCall, error, result: "SECRET-RESULT" });
    const run = post({ name: "run_command", id: "c1", args: { CommandLine: "SECRET-COMMAND" } });
    expect(run).toEqual({ event: "PostToolUse", input: expect.objectContaining({ tool_name: "run_command", tool_input: undefined }) });
    expect(JSON.stringify(run)).not.toContain("SECRET");
    expect(post({ name: "edit_file" }, "exit status 1")?.event).toBe("PostToolUseFailure");
    expect(isEditTool("edit_file")).toBe(true);

    const declare = post({ name: "call_mcp_tool", args: { ServerName: "deploycast_deploycast", ToolName: "declare_task", Arguments: '{"feature":12}' } });
    const input = declare?.input ?? {};
    expect(markFromTool(input["tool_name"] as string, input["tool_input"])).toEqual({ kind: "declare", feature: 12 });
    const other = post({ name: "call_mcp_tool", args: { ServerName: "notion_notion", ToolName: "notion-search", Arguments: '{"query":"SECRET"}' } });
    expect(other?.input["tool_input"]).toBeUndefined();
  });
});

describe("reading Antigravity transcripts", () => {
  it("counts model calls with tokens, the effort, prompts and subagents, without content", () => {
    const gemini = tempDir();
    mkdirSync(join(gemini, "antigravity-cli"), { recursive: true });
    writeFileSync(join(gemini, "antigravity-cli", "cli.log"), "I1215 started\nversion: 1.5.28\n");
    const path = brain(gemini, ROOT, [
      userInput(0, 1),
      planner(1, 1, "gemini-4-neon-high", 20_000, 0, 500),
      { step_index: 2, source: "MODEL", type: "GENERIC", status: "DONE", created_at: at(1, 40), content: "SECRET-OUTPUT" },
      // 文脈の圧縮。モデルは直前のもの。input_tokens はキャッシュの読み込みを含まない
      { step_index: 3, source: "SYSTEM", type: "CHECKPOINT", status: "DONE", created_at: at(1, 50), input_tokens: 6_000, cache_read_tokens: 500_000, output_tokens: 5_000, content: "SECRET" },
    ]);
    const generated = join(gemini, "antigravity-cli", "brain", ROOT, ".system_generated");
    mkdirSync(join(generated, "subagents"));
    writeFileSync(join(generated, "subagents", `${SUB}.json`), JSON.stringify({ conversationId: SUB, state: "SUBAGENT_STATE_ALIVE" }));
    brain(gemini, SUB, [planner(1, 1, "gemini-4-hydrogen-tiered-high", 1_000, 200, 50)]);

    const cursor = emptyCursor();
    readTranscript(path, cursor, [], "antigravity");
    expect(cursor.toolVersion).toBe("cli 1.5.28");
    expect(cursor.unrecognized).toBe(0);
    expect(Object.values(cursor.usage)).toEqual([
      expect.objectContaining({ modelId: "gemini-4-neon-high", inputTokens: 26_000, cacheReadTokens: 500_000, outputTokens: 5_500, thinkingTokens: null, requests: 2 }),
      expect.objectContaining({ modelId: "gemini-4-hydrogen-tiered-high", inputTokens: 1_000, cacheReadTokens: 200, requests: 1 }),
    ]);
    // hooks の知らせがなかったプロンプトを、記録から1回数える（ADR 0034）
    expect(cursor.promptStarts).toEqual(["2026-12-15T10:01:00.000Z"]);
    expect(cursor.turnModes?.["0"]?.effort).toBe("high");
    expect(cursor.turnUsage["0"]).toMatchObject({ requests: 3, subagentRequests: 1 });
    expect(JSON.stringify(cursor)).not.toContain("SECRET");

    // 続きから読んでも数え直さない
    readTranscript(path, cursor, [], "antigravity");
    expect(Object.values(cursor.usage)[0]?.requests).toBe(2);
  });

  it("reads the version from log/ when agy runs with its own data folder (Orca)", () => {
    const root = join(tempDir(), "agy-sessions", "2d2437e5");
    mkdirSync(join(root, "log"), { recursive: true });
    writeFileSync(join(root, "log", "acp-server-20261215_170837-1.log"), "I1215 start\nversion: 1.5.31\n");
    const logs = join(root, "brain", ROOT, ".system_generated", "logs");
    mkdirSync(logs, { recursive: true });
    writeFileSync(join(logs, "transcript_full.jsonl"), "");
    expect(antigravityVersion(join(logs, "transcript_full.jsonl"))).toBe("acp 1.5.31");
  });

  it("assigns a model call to the prompt in the same second (the transcript has whole seconds only)", () => {
    const gemini = tempDir();
    const path = brain(gemini, ROOT, [{ ...planner(1, 1, "gemini-4-neon-medium", 100, 0, 10), created_at: "2026-12-15T10:01:00Z" }]);
    const cursor = emptyCursor();
    readTranscript(path, cursor, ["2026-12-15T10:01:00.577Z"], "antigravity");
    expect(cursor.turnUsage["0"]?.requests).toBe(1);
  });

  it("prices Gemini models by the base model, and keeps the effort apart", () => {
    expect(normalizeModelId("gemini-4-neon-high")).toBe("gemini-4-neon");
    expect(normalizeModelId("gemini-4-hydrogen-tiered-high")).toBe("gemini-4-hydrogen");
    expect(normalizeModelId("gemini-3.8-flash-medium")).toBe("gemini-3.8-flash");
    expect(geminiEffort("gemini-4-neon-low")).toBe("low");
    expect(geminiEffort("claude-opus-5-5")).toBeNull();
    const usage = { inputTokens: 1_000_000, outputTokens: 1_000_000, cacheReadTokens: 1_000_000, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0 };
    expect(costMicroUsd(usage, "gemini-4-neon-high", new Date("2026-12-15T00:00:00Z"))).toBe(18_150_000);
    expect(costMicroUsd(usage, "gemini-3.8-flash-medium", new Date("2027-01-02T00:00:00Z"))).toBe(9_150_000);
    expect(costMicroUsd(usage, "gemini-4-neon", new Date("2026-11-01T00:00:00Z"))).toBeNull();
  });
});

describe("Antigravity session end to end", () => {
  let paths: Paths;
  let gemini: string;
  let cwd: string;
  beforeEach(() => {
    paths = tempPaths();
    gemini = paths.geminiHome;
    writeCredentials(paths.credentials, { apiKey: "dc_test", repoKey: "k", apiUrl: "http://localhost:8787" });
    cwd = tempDir();
    execFileSync("git", ["init", "-q"], { cwd });
    execFileSync("git", ["remote", "add", "origin", "https://github.com/o/r.git"], { cwd });
  });

  it("never points tests at the real home directory", () => {
    expect(paths.geminiHome.startsWith(join(homedir(), ".gemini"))).toBe(false);
  });

  it("records prompts, tools and usage from the hooks and the transcript, and sends no content", async () => {
    const transcript = brain(gemini, ROOT, [userInput(0, 1), planner(1, 1, "gemini-4-neon-medium", 20_000, 0, 500), planner(3, 2, "gemini-4-neon-medium", 2_000, 18_000, 100)]);
    const sent: unknown[] = [];
    const fetch = (async (_u: unknown, init?: RequestInit) => (sent.push(JSON.parse(String(init?.body))), new Response(null, { status: 202 }))) as typeof globalThis.fetch;
    const jobs: SendJob[] = [];
    let clock = Date.parse(at(1));
    const hook = async (event: string, extra: Record<string, unknown> = {}) => {
      const input = { conversationId: ROOT, rootConversationId: ROOT, transcriptPath: transcript, cwd, modelName: "gemini-4-neon-medium", lastUserInput: "SECRET-PROMPT", hookEventName: event, ...extra };
      await runHook(event, JSON.stringify(input), { paths, now: () => new Date(clock), fetch, detach: (j) => jobs.push(j) }, "antigravity");
      clock += 1_000;
    };
    await hook("SessionStart");
    await hook("PreInvocation", { invocationNum: 0, initialNumSteps: 1 });
    await hook("PreToolUse", { toolCall: { name: "run_command", args: { CommandLine: "SECRET" } }, stepIdx: 2 });
    await hook("PostToolUse", { toolCall: { name: "run_command", args: { CommandLine: "SECRET" } }, stepIdx: 2, error: "", result: "SECRET-RESULT" });
    await hook("PreInvocation", { invocationNum: 1, initialNumSteps: 3 });
    await hook("PostToolUse", { conversationId: SUB, toolCall: { name: "write_file" }, error: "boom" });
    await hook("Stop", { terminationReason: "NO_TOOL_CALL", continuationActive: false });

    expect(jobs).toEqual([{ ctx: { sessionId: ROOT, transcriptPath: transcript, cwd, tool: "antigravity" } }]);
    await runSendJob(jobs[0]!, { paths, now: () => new Date(clock), fetch });
    const s = ingestRequestSchema.parse(sent.at(-1)).sessions[0]!;
    expect(s).toMatchObject({ toolName: "antigravity", modelId: "gemini-4-neon-medium", userTurns: 1, toolCalls: 2, toolErrors: 1, usageStatus: "ok" });
    expect(s.repoHmac).toMatch(/^[0-9a-f]{64}$/);
    expect(s.usage).toEqual([expect.objectContaining({ modelId: "gemini-4-neon-medium", inputTokens: 22_000, cacheReadTokens: 18_000, outputTokens: 600, requests: 2 })]);
    expect(s.turns).toHaveLength(1);
    expect(s.turns[0]).toMatchObject({ source: "hooks", toolCalls: 2, effort: "medium", usage: expect.objectContaining({ requests: 2 }) });
    expect(JSON.stringify(sent)).not.toContain("SECRET");
    expect(readFileSync(join(paths.stateDir, `${ROOT}.events.jsonl`), "utf8")).not.toContain("SECRET");
  });

  it("does not count the turn that a Stop hook continued as a new prompt", async () => {
    const hook = (extra: Record<string, unknown>) =>
      runHook("PreInvocation", JSON.stringify({ conversationId: ROOT, rootConversationId: ROOT, cwd, invocationNum: 0, ...extra }), { paths, detach: () => {} }, "antigravity");
    await hook({ lastUserInput: "build feature" });
    recordEvent(paths.stateDir, ROOT, { e: "stop", t: at(2) });
    recordEvent(paths.stateDir, ROOT, { e: "nudge", t: at(2), kind: "declare" });
    await hook({ lastUserInput: "build feature" });
    expect(readEvents(paths.stateDir, ROOT).filter((e) => e.e === "prompt")).toHaveLength(1);
    await hook({ lastUserInput: "next one" });
    await hook({ lastUserInput: "next one" });
    expect(readEvents(paths.stateDir, ROOT).filter((e) => e.e === "prompt")).toHaveLength(3);
  });
});

describe("Antigravity plugin", () => {
  it("places hooks and the MCP server in its own plugin folder, and removes only that", () => {
    const paths = tempPaths();
    expect(installAntigravityPlugin(paths, "/opt/node/bin/node")).toBe(true);
    expect(installAntigravityPlugin(paths, "/opt/node/bin/node")).toBe(false); // 変わらなければ書かない
    const files = antigravityPluginFiles(paths.binFile, "/opt/node/bin/node");
    const hooks = JSON.parse(files["hooks.json"]!) as { deploycast: Record<string, { command?: string; hooks?: { command: string }[] }[]> };
    expect(Object.keys(hooks.deploycast)).toEqual(["SessionStart", "PreInvocation", "PreToolUse", "PostToolUse", "Stop"]);
    expect(hooks.deploycast["Stop"]?.[0]?.command).toBe(`"/opt/node/bin/node" "${paths.binFile}" hook Stop --tool antigravity`);
    expect(hooks.deploycast["PreToolUse"]?.[0]?.hooks?.[0]?.command).toContain("hook PreToolUse --tool antigravity");
    expect(JSON.parse(readFileSync(join(paths.antigravityPlugin, "mcp_config.json"), "utf8"))).toEqual({
      mcpServers: { deploycast: { command: "/opt/node/bin/node", args: [paths.binFile, "mcp"] } },
    });

    removeAntigravityPlugin(paths);
    expect(existsSync(paths.antigravityPlugin)).toBe(false);
    // 名前の違うプラグイン（ユーザーが同じ名前のフォルダを使っていた）は消さない
    mkdirSync(paths.antigravityPlugin, { recursive: true });
    writeFileSync(join(paths.antigravityPlugin, "plugin.json"), JSON.stringify({ name: "someone-else" }));
    removeAntigravityPlugin(paths);
    expect(existsSync(paths.antigravityPlugin)).toBe(true);
  });
});
