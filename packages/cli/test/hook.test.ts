import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ingestRequestSchema, normalizeRemoteUrl, repoHmac } from "@deploycast/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { writeCredentials } from "../src/credentials.ts";
import { runHook } from "../src/hook.ts";
import type { Paths } from "../src/paths.ts";
import { assistantLine, tempDir, tempPaths, userLine } from "./helpers.ts";

const REPO_KEY = "test-repo-key";

function gitRepo(): string {
  const dir = tempDir("deploycast-repo-");
  const run = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "ignore" });
  run("init", "-q", "-b", "main");
  run("config", "user.email", "t@example.com");
  run("config", "user.name", "t");
  run("remote", "add", "origin", "git@github.com:Acme/Secret-Project.git");
  writeFileSync(join(dir, "a.txt"), "one\n");
  run("add", ".");
  run("commit", "-q", "-m", "init");
  run("checkout", "-q", "-b", "123-fix-login");
  return dir;
}

interface Captured {
  requests: { auth: string | null; body: unknown }[];
  fetch: typeof fetch;
}

function fakeServer(status = 202): Captured {
  const requests: Captured["requests"] = [];
  const fakeFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    requests.push({
      auth: new Headers(init?.headers).get("authorization"),
      body: JSON.parse(String(init?.body)),
    });
    return new Response(null, { status });
  }) as typeof fetch;
  return { requests, fetch: fakeFetch };
}

let paths: Paths;
let repo: string;
let transcript: string;
let clock: number;

function input(extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    session_id: "sess-1",
    transcript_path: transcript,
    cwd: repo,
    last_assistant_message: "SECRET-LAST-MESSAGE",
    tool_input: { command: "cat secret.txt" },
    ...extra,
  });
}

async function hook(event: string, extra: Record<string, unknown> = {}, server?: Captured, env: Record<string, string> = {}): Promise<void> {
  clock += 60_000;
  await runHook(event, input(extra), {
    paths,
    now: () => new Date(clock),
    env,
    ...(server ? { fetch: server.fetch } : {}),
  });
}

beforeEach(() => {
  paths = tempPaths();
  writeCredentials(paths.credentials, { apiKey: "dc_test", repoKey: REPO_KEY, apiUrl: "http://localhost:8787" });
  repo = gitRepo();
  transcript = join(tempDir(), "sess-1.jsonl");
  clock = Date.parse("2026-10-06T10:00:00Z");
});

describe("runHook (end to end)", () => {
  it("identifies the repository even for a session that was open before init (no SessionStart)", async () => {
    const server = fakeServer();
    await hook("UserPromptSubmit", { prompt: "x" });
    writeFileSync(transcript, `${userLine()}\n${assistantLine({ id: "m1", output: 5, at: "2026-10-06T10:02:30Z" })}\n`);
    await hook("Stop", {}, server);
    const s = ingestRequestSchema.parse(server.requests[0]?.body).sessions[0];
    expect(s?.repoHmac).toBe(await repoHmac(REPO_KEY, normalizeRemoteUrl("git@github.com:Acme/Secret-Project.git") ?? ""));
  });

  it("records a session and sends a valid, content-free snapshot on Stop", async () => {
    const server = fakeServer();
    await hook("SessionStart", { source: "startup", model: "claude-opus-5-5" });
    await hook("UserPromptSubmit", { prompt: "SECRET-USER-PROMPT", permission_mode: "acceptEdits" });
    const m1 = assistantLine({ id: "m1", output: 5, at: "2026-10-06T10:02:30Z" });
    writeFileSync(transcript, `${userLine()}\n${m1}\n${m1}\n`);
    await hook("PostToolUse", { tool_name: "Bash" });
    await hook("PostToolUseFailure", { tool_name: "Bash" });
    writeFileSync(join(repo, "a.txt"), "one\ntwo\nthree\n");
    await hook("Stop", {}, server);

    expect(server.requests).toHaveLength(1);
    expect(server.requests[0]?.auth).toBe("Bearer dc_test");
    const body = ingestRequestSchema.parse(server.requests[0]?.body);
    const s = body.sessions[0];
    expect(s).toMatchObject({
      sessionId: "sess-1",
      toolName: "claude-code",
      toolVersion: "2.1.290",
      modelId: "claude-opus-5-5",
      startSource: "startup",
      branch: "123-fix-login",
      toolCalls: 2,
      toolErrors: 1,
      userTurns: 1,
      filesChanged: 1,
      linesAdded: 2,
      linesDeleted: 0,
      usageStatus: "ok",
    });
    expect(s?.usage).toEqual([expect.objectContaining({ outputTokens: 5, requests: 1 })]);
    expect(s?.turns).toEqual([
      {
        index: 0,
        startedAt: "2026-10-06T10:02:00.000Z",
        endedAt: "2026-10-06T10:05:00.000Z",
        permissionMode: "acceptEdits",
        interrupted: false,
        toolCalls: 2,
        toolErrors: 1,
        toolsNotCompleted: 0,
        permissionAsks: 0,
        autoDenials: 0,
        usage: {
          inputTokens: 10,
          outputTokens: 5,
          cacheReadTokens: 100,
          cacheWriteTokens: 0,
          requests: 1,
          maxContextTokens: 110,
          subagentRequests: 0,
          subagentTokens: 0,
          fastRequests: 0,
          thinkingTokens: null,
          subagentInputTokens: 0,
          subagentCacheReadTokens: 0,
          subagentOutputTokens: 0,
        },
        command: null,
        commandArg: null,
        planMode: false,
        goalActive: false,
        continuations: 0,
        effort: null,
        selfCorrections: 0,
        promptCheck: "none",
        permissionWaitSeconds: 0,
        lastEventAt: "2026-10-06T10:05:00.000Z",
        compactions: 0,
        autoCompactions: 0,
        source: "hooks",
      },
    ]);
    expect(s?.repoHmac).toBe(await repoHmac(REPO_KEY, normalizeRemoteUrl("git@github.com:Acme/Secret-Project.git") ?? ""));

    // 本文・ファイル名・リポジトリ名は送らない
    const raw = JSON.stringify(server.requests[0]?.body);
    for (const secret of ["SECRET-", "a.txt", "Secret-Project", "secret-project", "cat secret"]) {
      expect(raw).not.toContain(secret);
    }
    expect(readdirSync(paths.outboxDir).filter((f) => f.endsWith(".json"))).toEqual([]);
  });

  it("records per-turn autonomy, interruptions, rejected tools and usage", async () => {
    const server = fakeServer();
    await hook("SessionStart", { model: "claude-opus-5-5" }); // 10:01
    await hook("UserPromptSubmit", { permission_mode: "default" }); // 10:02 ターン0
    await hook("PreToolUse", { tool_name: "Edit" });
    await hook("PreToolUse", { tool_name: "Bash" });
    await hook("PermissionRequest", { tool_name: "Bash" });
    await hook("PostToolUse", { tool_name: "Edit" }); // Bash は拒否されて完了しない
    await hook("UserPromptSubmit", { permission_mode: "bypassPermissions" }); // 10:07 ターン1（ターン0は Stop なし＝中断）
    await hook("PermissionDenied", { tool_name: "Bash" });
    await hook("PreToolUse", { tool_name: "Bash" });
    await hook("PostToolUseFailure", { tool_name: "Bash" });

    const subDir = join(transcript.replace(/\.jsonl$/, ""), "subagents");
    mkdirSync(subDir, { recursive: true });
    writeFileSync(
      transcript,
      [
        assistantLine({ id: "before", output: 1, at: "2026-10-06T10:01:30Z" }),
        assistantLine({ id: "m1", output: 5, at: "2026-10-06T10:03:30Z" }),
        assistantLine({ id: "m2", output: 5, at: "2026-10-06T10:08:30Z" }),
      ].join("\n") + "\n",
    );
    writeFileSync(join(subDir, "agent-a.jsonl"), `${assistantLine({ id: "m3", input: 1, output: 2, cacheRead: 50, at: "2026-10-06T10:09:30Z" })}\n`);
    await hook("Stop", {}, server); // 10:11

    const s = ingestRequestSchema.parse(server.requests[0]?.body).sessions[0];
    expect(s?.turns[0]).toMatchObject({
      permissionMode: "default",
      interrupted: true,
      endedAt: null,
      toolCalls: 1,
      toolErrors: 0,
      toolsNotCompleted: 1,
      permissionAsks: 1,
      autoDenials: 0,
      usage: { inputTokens: 10, outputTokens: 5, requests: 1, maxContextTokens: 110, subagentRequests: 0 },
    });
    expect(s?.turns[1]).toMatchObject({
      permissionMode: "bypassPermissions",
      interrupted: false,
      endedAt: "2026-10-06T10:11:00.000Z",
      toolCalls: 1,
      toolErrors: 1,
      toolsNotCompleted: 0,
      permissionAsks: 0,
      autoDenials: 1,
      usage: {
        inputTokens: 11,
        outputTokens: 7,
        cacheReadTokens: 150,
        cacheWriteTokens: 0,
        requests: 2,
        maxContextTokens: 110,
        subagentRequests: 1,
        subagentTokens: 53,
      },
    });
    // 最初のプロンプトより前の応答はターンに入れないが、セッションの合計には入る
    expect(s?.usage[0]?.outputTokens).toBe(13);
  });

  it("keeps the snapshot for retry when the server is unreachable, then sends the latest one", async () => {
    const down = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    await hook("SessionStart", { model: "claude-opus-5-5" });
    writeFileSync(transcript, `${assistantLine({ id: "m1", output: 5 })}\n`);
    await hook("Stop", {}, { requests: [], fetch: down });
    expect(readdirSync(paths.outboxDir).filter((f) => f.endsWith(".json"))).toHaveLength(1);

    const server = fakeServer();
    writeFileSync(transcript, `${assistantLine({ id: "m1", output: 5 })}\n${assistantLine({ id: "m2", output: 4 })}\n`);
    await hook("SessionEnd", { reason: "prompt_input_exit" }, server);
    const s = ingestRequestSchema.parse(server.requests[0]?.body).sessions[0];
    expect(s?.usage[0]?.outputTokens).toBe(9);
    expect(s?.endReason).toBe("prompt_input_exit");
    expect(s?.endedAt).not.toBeNull();
  });

  it("records modes and commands per turn, without prompt text or custom command names", async () => {
    const server = fakeServer();
    await hook("SessionStart", { model: "claude-opus-5-5" }); // 10:01
    await hook("UserPromptSubmit", { prompt: "/plan SECRET-PLAN-TEXT", permission_mode: "plan" }); // 10:02 ターン0
    await hook("Stop", {}, server); // 10:03
    // AI を動かさないコマンド：Stop が来なくても中断に数えない
    await hook("UserPromptSubmit", { prompt: "/fast", permission_mode: "default" }); // 10:04 ターン1
    await hook("UserPromptSubmit", { prompt: "/goal SECRET-GOAL-CONDITION", permission_mode: "auto" }); // 10:05 ターン2
    await hook("PreToolUse");
    await hook("PostToolUse");
    await hook("Stop", {}, server); // 10:08 Goal でプロンプトなしに続く
    await hook("Stop", {}, server); // 10:09
    await hook("Stop", {}, server); // 10:10
    await hook("UserPromptSubmit", { prompt: "/acme-secret-deploy SECRET-ARG", permission_mode: "auto" }); // 10:11 ターン3
    await hook("UserPromptSubmit", { prompt: "plain SECRET-PROMPT", permission_mode: "auto" }); // 10:12 ターン4（ターン3は中断）
    writeFileSync(
      transcript,
      [
        assistantLine({ id: "a", output: 1, speed: "fast", at: "2026-10-06T10:05:30Z" }),
        assistantLine({ id: "b", output: 1, speed: "fast", at: "2026-10-06T10:08:30Z" }),
        assistantLine({ id: "c", output: 1, at: "2026-10-06T10:09:30Z" }),
      ].join("\n") + "\n",
    );
    await hook("Stop", {}, server); // 10:13

    const s = ingestRequestSchema.parse(server.requests.at(-1)?.body).sessions[0];
    const pick = (t: NonNullable<typeof s>["turns"][number]) => ({
      command: t.command,
      commandArg: t.commandArg,
      planMode: t.planMode,
      goalActive: t.goalActive,
      continuations: t.continuations,
      interrupted: t.interrupted,
      fastRequests: t.usage?.fastRequests ?? null,
    });
    expect(s?.turns.map(pick)).toEqual([
      { command: "plan", commandArg: "text", planMode: true, goalActive: false, continuations: 0, interrupted: false, fastRequests: null },
      { command: "fast", commandArg: null, planMode: false, goalActive: false, continuations: 0, interrupted: false, fastRequests: null },
      { command: "goal", commandArg: "text", planMode: false, goalActive: true, continuations: 2, interrupted: false, fastRequests: 2 },
      { command: "custom", commandArg: "text", planMode: false, goalActive: false, continuations: 0, interrupted: true, fastRequests: null },
      { command: null, commandArg: null, planMode: false, goalActive: false, continuations: 0, interrupted: false, fastRequests: null },
    ]);
    // Goal のターンは、プロンプトなしに続いた最後の Stop まで
    expect(s?.turns[2]?.endedAt).toBe("2026-10-06T10:10:00.000Z");
    const raw = JSON.stringify(server.requests.map((r) => r.body));
    for (const secret of ["SECRET", "acme"]) expect(raw).not.toContain(secret);
    // PC の中のイベントログにも文章を残さない
    const logs = readdirSync(paths.stateDir).map((f) => readFileSync(join(paths.stateDir, f), "utf8")).join("");
    expect(logs).not.toContain("SECRET");
    expect(logs).not.toContain("acme");
  });

  it("sends only the subscription plan name, not the account details (ADR 0022)", async () => {
    const server = fakeServer();
    mkdirSync(join(paths.claudeJson, ".."), { recursive: true });
    writeFileSync(
      paths.claudeJson,
      JSON.stringify({ oauthAccount: { emailAddress: "SECRET@example.com", organizationName: "SECRET-ORG", organizationType: "claude_max", userRateLimitTier: "default_claude_max_5x" } }),
    );
    await hook("SessionStart", { model: "claude-opus-5-5" });
    await hook("Stop", {}, server);
    expect(ingestRequestSchema.parse(server.requests[0]?.body).sessions[0]?.subscription).toBe("claude_max_5x");
    expect(JSON.stringify(server.requests[0]?.body)).not.toContain("SECRET");
  });

  it("records failures and model switches", async () => {
    const server = fakeServer();
    await hook("SessionStart", { model: "claude-opus-5-5" });
    await hook("PostModelSwitch", { from_model: "claude-opus-5-5", to_model: "claude-sonnet-5-5" });
    await hook("UserPromptSubmit");
    await hook("StopFailure", { error_type: "rate_limit", error_message: "SECRET-ERROR-TEXT" });
    await hook("Stop", {}, server);
    const s = ingestRequestSchema.parse(server.requests[0]?.body).sessions[0];
    expect(s?.modelSwitches).toEqual([expect.objectContaining({ fromModel: "claude-opus-5-5", toModel: "claude-sonnet-5-5" })]);
    expect(s?.failures).toEqual([expect.objectContaining({ kind: "rate_limit" })]);
    expect(s?.turns[0]?.endedAt).not.toBeNull();
    expect(JSON.stringify(server.requests[0]?.body)).not.toContain("SECRET-ERROR-TEXT");
  });

  it("sends parse_failed with no usage instead of zero cost when the transcript is unreadable", async () => {
    const server = fakeServer();
    await hook("SessionStart", { model: "claude-opus-5-5" });
    writeFileSync(transcript, `${JSON.stringify({ type: "assistant", version: "9.0.0", message: { weird: true } })}\n`);
    await hook("Stop", {}, server);
    const s = ingestRequestSchema.parse(server.requests[0]?.body).sessions[0];
    expect(s?.usageStatus).toBe("parse_failed");
    expect(s?.usage).toEqual([]);
    expect(s?.modelId).toBe("claude-opus-5-5");
  });

  it("does nothing without credentials", async () => {
    const server = fakeServer();
    const bare = tempPaths();
    await runHook("Stop", input(), { paths: bare, fetch: server.fetch });
    expect(server.requests).toHaveLength(0);
    expect(existsSync(bare.stateDir)).toBe(false);
  });

  it("ignores malformed input and unknown events without throwing", async () => {
    await expect(runHook("Stop", "not json", { paths })).resolves.toBeUndefined();
    await expect(runHook("PreToolUse", input(), { paths })).resolves.toBeUndefined();
    await expect(runHook("Stop", JSON.stringify({ cwd: repo }), { paths })).resolves.toBeUndefined();
  });

  it("works outside a git repository", async () => {
    const server = fakeServer();
    repo = tempDir("deploycast-nogit-");
    await hook("SessionStart", { model: "claude-opus-5-5" });
    await hook("Stop", {}, server);
    const s = ingestRequestSchema.parse(server.requests[0]?.body).sessions[0];
    expect(s).toMatchObject({ repoHmac: null, branch: null, headCommit: null, filesChanged: 0 });
  });

  it("uses the repository of the Claude Code session that launched it when working outside a repository", async () => {
    const server = fakeServer();
    await hook("SessionStart", { session_id: "parent", model: "claude-opus-5-5" });
    repo = tempDir("deploycast-scratch-");
    await hook("SessionStart", { model: "gpt-5.5" }, undefined, { CLAUDE_CODE_SESSION_ID: "parent" });
    await hook("Stop", {}, server, { CLAUDE_CODE_SESSION_ID: "parent" });
    const s = ingestRequestSchema.parse(server.requests[0]?.body).sessions.find((x) => x.sessionId === "sess-1");
    expect(s?.repoHmac).toBe(await repoHmac(REPO_KEY, normalizeRemoteUrl("git@github.com:Acme/Secret-Project.git") ?? ""));
  });
});

describe("commits of a session that started before the first commit (ADR 0030 §3)", () => {
  it("takes commits made after the session started when there was no HEAD at the start", async () => {
    const { commitsSince } = await import("../src/git.ts");
    const dir = tempDir("deploycast-empty-");
    const run = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "ignore" });
    run("init", "-q", "-b", "main");
    run("config", "user.email", "t@example.com");
    run("config", "user.name", "t");
    const startedAt = new Date(Date.now() - 60_000).toISOString();
    writeFileSync(join(dir, "a.txt"), "one\n");
    run("add", ".");
    run("commit", "-q", "-m", "first");
    expect(commitsSince(dir, null, startedAt)).toHaveLength(1);
    // セッションを始める前のコミットは拾わない
    expect(commitsSince(dir, null, new Date(Date.now() + 3_600_000).toISOString())).toEqual([]);
    expect(commitsSince(dir, null)).toEqual([]);
  });
});

describe("usage the recorder did not see (ADR 0034)", () => {
  /** Claude Code の transcript の user 行（本文は読まない。promptId と時刻だけを使う） */
  const promptAt = (promptId: string, at: string, extra: Record<string, unknown> = {}) =>
    JSON.stringify({ type: "user", version: "2.1.317", timestamp: at, promptId, origin: { kind: "human" }, message: { role: "user", content: "SECRET-OLD-PROMPT" }, ...extra });
  const toolResultAt = (promptId: string, at: string) =>
    JSON.stringify({ type: "user", version: "2.1.317", timestamp: at, promptId, toolUseResult: {}, message: { role: "user", content: [{ type: "tool_result", content: "SECRET-TOOL-OUTPUT" }] } });

  it("counts prompts from the conversation log for a session opened before init, and dates it when it was used", async () => {
    const server = fakeServer();
    writeFileSync(
      transcript,
      [
        promptAt("p1", "2026-10-01T09:00:00Z"),
        assistantLine({ id: "a1", output: 5, at: "2026-10-01T09:00:30Z" }),
        toolResultAt("p1", "2026-10-01T09:01:00Z"),
        assistantLine({ id: "a2", output: 7, at: "2026-10-01T09:02:00Z" }),
        promptAt("p2", "2026-10-02T09:00:00Z"),
        assistantLine({ id: "a3", output: 11, at: "2026-10-02T09:00:40Z" }),
      ].join("\n") + "\n",
    );
    // つないだあとに閉じた：届くのは終了の知らせだけ
    await hook("SessionEnd", { reason: "other" }, server); // 10:01
    const s = ingestRequestSchema.parse(server.requests[0]?.body).sessions[0];
    expect(s?.startedAt).toBe("2026-10-01T09:00:00.000Z");
    expect(s?.observedFrom).toBe("2026-10-06T10:01:00.000Z");
    expect(s?.userTurns).toBe(2);
    expect(s?.turns.map((t) => [t.index, t.startedAt, t.endedAt, t.source, t.usage?.outputTokens, t.toolCalls])).toEqual([
      [0, "2026-10-01T09:00:00.000Z", "2026-10-01T09:02:00.000Z", "transcript", 12, undefined],
      [1, "2026-10-02T09:00:00.000Z", "2026-10-02T09:00:40.000Z", "transcript", 11, undefined],
    ]);
    expect(JSON.stringify(server.requests[0]?.body)).not.toContain("SECRET");
  });

  it("puts earlier prompts before the hook turns and shifts the hook turns, feature marks and prompt numbers", async () => {
    const server = fakeServer();
    await hook("UserPromptSubmit", { prompt: "x" }); // 10:01 hooks のターン
    await hook("PostToolUse", { tool_name: "mcp__deploycast__declare_task", tool_input: { feature: 3 } });
    writeFileSync(
      transcript,
      [
        promptAt("old", "2026-10-06T08:00:00Z"),
        assistantLine({ id: "a1", output: 5, at: "2026-10-06T08:00:30Z" }),
        // hooks で数えたプロンプトと同じもの（60秒以内）は数えない
        promptAt("now", "2026-10-06T10:00:59Z"),
        assistantLine({ id: "a2", output: 7, at: "2026-10-06T10:01:30Z" }),
      ].join("\n") + "\n",
    );
    await hook("Stop", {}, server);
    const s = ingestRequestSchema.parse(server.requests[0]?.body).sessions[0];
    expect(s?.turns.map((t) => [t.index, t.source, t.usage?.outputTokens])).toEqual([
      [0, "transcript", 5],
      [1, "hooks", 7],
    ]);
    expect(s?.userTurns).toBe(2);
    expect(s?.startedAt).toBe("2026-10-06T08:00:00.000Z");
    expect(s?.featureMarks).toEqual([expect.objectContaining({ turnIndex: 1, feature: 3 })]);
    const { unobservedTurnCount } = await import("../src/session.ts");
    expect(unobservedTurnCount(paths.stateDir, "sess-1")).toBe(1);
  });

  it("does not add turns for sessions the recorder saw from the start", async () => {
    const server = fakeServer();
    await hook("SessionStart", { source: "startup" }); // 10:01
    await hook("UserPromptSubmit", { prompt: "x" }); // 10:02
    writeFileSync(transcript, `${promptAt("p", "2026-10-06T10:02:00Z")}\n${assistantLine({ id: "a", output: 5, at: "2026-10-06T10:02:30Z" })}\n`);
    await hook("Stop", {}, server);
    const s = ingestRequestSchema.parse(server.requests[0]?.body).sessions[0];
    expect(s?.turns.map((t) => t.source)).toEqual(["hooks"]);
    expect(s?.startedAt).toBe("2026-10-06T10:01:00.000Z");
  });

  it("re-reads a session read by an older CLI that never saw a prompt, without counting its tokens twice", async () => {
    const server = fakeServer();
    writeFileSync(transcript, `${promptAt("p1", "2026-10-01T09:00:00Z")}\n${assistantLine({ id: "a1", output: 5, at: "2026-10-01T09:00:30Z" })}\n`);
    // 前の版の CLI が最後まで読んだ読み取り位置（promptStarts がない）
    const { readTranscript, emptyCursor } = await import("../src/transcript.ts");
    const old = emptyCursor();
    readTranscript(transcript, old, [], "claude-code");
    const { promptStarts: _p, seenPrompts: _s, promptLastAt: _l, ...legacy } = old;
    mkdirSync(paths.stateDir, { recursive: true });
    writeFileSync(join(paths.stateDir, "sess-1.cursor.json"), JSON.stringify({ ...legacy, turnUsage: {} }));
    await hook("SessionEnd", { reason: "other" }, server);
    const s = ingestRequestSchema.parse(server.requests[0]?.body).sessions[0];
    expect(s?.usage).toEqual([expect.objectContaining({ outputTokens: 5, requests: 1 })]);
    expect(s?.turns.map((t) => [t.source, t.usage?.outputTokens])).toEqual([["transcript", 5]]);
  });

  it("counts Codex turns from task_started in the rollout", async () => {
    const { promptLine } = await import("../src/transcript.ts");
    const at = "2026-10-01T09:00:00.000Z";
    expect(promptLine({ type: "event_msg", timestamp: at, payload: { type: "task_started" } }, "codex")).toEqual({ key: `t:${at}`, at: Date.parse(at) });
    expect(promptLine({ type: "event_msg", timestamp: at, payload: { type: "turn_started" } }, "codex")?.at).toBe(Date.parse(at));
    expect(promptLine({ type: "event_msg", timestamp: at, payload: { type: "user_message", message: "SECRET" } }, "codex")).toBeNull();
    // Claude Code：サブエージェントの行と、promptId も origin もない行は数えない
    expect(promptLine({ type: "user", timestamp: at, promptId: "p", isSidechain: true }, "claude-code")).toBeNull();
    expect(promptLine({ type: "user", timestamp: at }, "claude-code")).toBeNull();
    expect(promptLine({ type: "user", timestamp: at, origin: { kind: "human" } }, "claude-code")?.at).toBe(Date.parse(at));
  });
});
