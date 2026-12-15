import { execFileSync } from "node:child_process";
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ingestRequestSchema, normalizeRemoteUrl, repoHmac } from "@deploycast/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { writeCredentials } from "../src/credentials.ts";
import { runHook, type Tool } from "../src/hook.ts";
import type { Paths } from "../src/paths.ts";
import {
  CHILD_SESSION_HINT,
  markFromTool,
  mcpRegistered,
  readTaskCache,
  refreshTaskCache,
  sessionContext,
  stopNudge,
  TASKS_REFRESH_MS,
  TRANSCRIPT_WARNING,
} from "../src/progress.ts";
import { addHooks, hookCommand } from "../src/settings.ts";
import { tempDir, tempPaths } from "./helpers.ts";

const REPO_KEY = "test-repo-key";
const REMOTE = "git@github.com:Acme/Secret-Project.git";

let paths: Paths;
let repo: string;
let hmac: string;
let clock: number;

function gitRepo(): string {
  const dir = tempDir("deploycast-repo-");
  const run = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "ignore" });
  run("init", "-q", "-b", "main");
  run("config", "user.email", "t@example.com");
  run("config", "user.name", "t");
  run("remote", "add", "origin", REMOTE);
  writeFileSync(join(dir, "a.txt"), "one\n");
  run("add", ".");
  run("commit", "-q", "-m", "init");
  return dir;
}

function input(extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ session_id: "sess-1", transcript_path: null, cwd: repo, ...extra });
}

async function hook(event: string, extra: Record<string, unknown> = {}, fetchFn?: typeof fetch): Promise<void> {
  clock += 60_000;
  await runHook(event, input(extra), { paths, now: () => new Date(clock), ...(fetchFn ? { fetch: fetchFn } : {}) });
}

function registerMcp(tool: Tool = "claude-code"): void {
  const file = tool === "codex" ? paths.codexConfig : paths.claudeJson;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(
    file,
    tool === "codex"
      ? `[mcp_servers.deploycast]\ncommand = "node"\nargs = ["${paths.binFile}", "mcp"]\n`
      : JSON.stringify({ mcpServers: { deploycast: { type: "stdio", command: "node", args: [paths.binFile, "mcp"] } } }),
  );
}

function tasksServer(tasks: unknown[] = [{ number: 1, name: "ログイン機能", state: "done" }, { number: 2, name: "退会機能", state: "todo" }]) {
  const calls: { url: string; auth: string | null; body: unknown }[] = [];
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), auth: new Headers(init?.headers).get("authorization"), body: JSON.parse(String(init?.body)) });
    if (String(url).endsWith("/v1/mcp/tasks")) return Response.json({ repository: "Acme/Secret-Project", tasks });
    return new Response(null, { status: 202 });
  }) as typeof fetch;
  return { calls, fetch: f };
}

beforeEach(async () => {
  paths = tempPaths();
  writeCredentials(paths.credentials, { apiKey: "dc_ingest", readKey: "dc_read", repoKey: REPO_KEY, apiUrl: "http://localhost:8787" });
  repo = gitRepo();
  hmac = await repoHmac(REPO_KEY, normalizeRemoteUrl(REMOTE) ?? "");
  clock = Date.parse("2026-10-08T10:00:00Z");
});

describe("markFromTool", () => {
  it("reads only the feature number of deploycast's own declare/complete calls", () => {
    expect(markFromTool("mcp__deploycast__declare_task", { feature: 3, self_estimate_minutes: 20 })).toEqual({ kind: "declare", feature: 3 });
    expect(markFromTool("mcp__my-deploycast__complete_task", { feature: 4, domain: "auth" })).toEqual({ kind: "complete", feature: 4 });
    expect(markFromTool("mcp__other__declare_task", { feature: 3 })).toBeNull();
    expect(markFromTool("mcp__deploycast__get_status", {})).toBeNull();
    expect(markFromTool("mcp__deploycast__declare_task", { feature: "3" })).toBeNull();
    expect(markFromTool("Bash", { command: "x" })).toBeNull();
  });
});

describe("mcpRegistered", () => {
  it("finds the deploycast MCP server in Claude Code and Codex settings", () => {
    expect(mcpRegistered(paths, "claude-code")).toBe(false);
    registerMcp("claude-code");
    expect(mcpRegistered(paths, "claude-code")).toBe(true);
    expect(mcpRegistered(paths, "codex")).toBe(false);
    registerMcp("codex");
    expect(mcpRegistered(paths, "codex")).toBe(true);
  });
});

describe("feature marks in the snapshot", () => {
  it("sends the turn, feature number and kind of each declaration, and nothing else from tool_input", async () => {
    const server = tasksServer();
    await hook("SessionStart", { source: "startup" });
    await hook("UserPromptSubmit", { prompt: "ログインを作って" });
    await hook("PostToolUse", { tool_name: "mcp__deploycast__declare_task", tool_input: { feature: 1, self_estimate_minutes: 30 } });
    await hook("UserPromptSubmit", { prompt: "次は退会" });
    await hook("PostToolUse", { tool_name: "mcp__deploycast__complete_task", tool_input: { feature: 1 } });
    await hook("PostToolUse", { tool_name: "mcp__deploycast__declare_task", tool_input: { feature: 2 } });
    // 失敗した呼び出しは申告にしない
    await hook("PostToolUseFailure", { tool_name: "mcp__deploycast__complete_task", tool_input: { feature: 2 } });
    await hook("Stop", {}, server.fetch);
    const ingest = server.calls.find((c) => c.url.endsWith("/v1/ingest"));
    const s = ingestRequestSchema.parse(ingest?.body).sessions[0];
    expect(s?.featureMarks).toEqual([
      { turnIndex: 0, feature: 1, kind: "declare", at: "2026-10-08T10:03:00.000Z" },
      { turnIndex: 1, feature: 1, kind: "complete", at: "2026-10-08T10:05:00.000Z" },
      { turnIndex: 1, feature: 2, kind: "declare", at: "2026-10-08T10:06:00.000Z" },
    ]);
  });
});

describe("task list cache", () => {
  it("is refreshed with the read key only when the MCP server is registered, at most once an hour", async () => {
    const server = tasksServer();
    const opts = { now: new Date(clock), fetch: server.fetch, timeoutMs: 1_000 };
    const creds = { apiKey: "dc_ingest", readKey: "dc_read", repoKey: REPO_KEY, apiUrl: "http://localhost:8787" };
    await refreshTaskCache(paths, creds, hmac, "claude-code", opts);
    expect(server.calls).toHaveLength(0);

    registerMcp();
    await refreshTaskCache(paths, creds, hmac, "claude-code", opts);
    expect(server.calls).toEqual([{ url: "http://localhost:8787/v1/mcp/tasks", auth: "Bearer dc_read", body: { repoHmac: hmac } }]);
    expect(readTaskCache(paths.stateDir, hmac)?.tasks).toHaveLength(2);
    // 機能の名前が入るので本人だけが読める
    expect(statSync(join(paths.stateDir, `tasks-${hmac.slice(0, 32)}.json`)).mode & 0o777).toBe(0o600);

    await refreshTaskCache(paths, creds, hmac, "claude-code", { ...opts, now: new Date(clock + 60_000) });
    expect(server.calls).toHaveLength(1);
    await refreshTaskCache(paths, creds, hmac, "claude-code", { ...opts, now: new Date(clock + TASKS_REFRESH_MS + 1) });
    expect(server.calls).toHaveLength(2);
  });

  it("is refreshed by the SessionStart hook", async () => {
    registerMcp();
    const server = tasksServer();
    await hook("SessionStart", { source: "startup" }, server.fetch);
    expect(readTaskCache(paths.stateDir, hmac)?.tasks.map((t) => t.number)).toEqual([1, 2]);
  });
});

describe("sessionContext", () => {
  it("gives the agent the task list and the instruction to declare", async () => {
    registerMcp();
    await hook("SessionStart", { source: "startup" }, tasksServer().fetch);
    const out = await sessionContext(input({ source: "startup" }), { paths }, "claude-code");
    const json = JSON.parse(out ?? "{}") as { hookSpecificOutput: { hookEventName: string; additionalContext: string } };
    expect(json.hookSpecificOutput.hookEventName).toBe("SessionStart");
    expect(json.hookSpecificOutput.additionalContext).toContain("declare_task");
    expect(json.hookSpecificOutput.additionalContext).toContain("#1 ログイン機能（完了）");
    expect(json.hookSpecificOutput.additionalContext).toContain("#2 退会機能（未着手）");
  });

  it("outputs nothing without the MCP server or a task list", async () => {
    expect(await sessionContext(input(), { paths }, "claude-code")).toBeNull();
    registerMcp();
    expect(await sessionContext(input(), { paths }, "claude-code")).toBeNull();
    await hook("SessionStart", { source: "startup" }, tasksServer([]).fetch);
    expect(await sessionContext(input(), { paths }, "claude-code")).toBeNull();
  });
});

describe("stopNudge", () => {
  const nudge = (extra: Record<string, unknown> = {}) => stopNudge(input(extra), { paths, now: () => new Date(clock) }, "claude-code");

  beforeEach(async () => {
    registerMcp();
    await hook("SessionStart", { source: "startup" }, tasksServer().fetch);
    await hook("UserPromptSubmit", { prompt: "x" });
  });

  it("does nothing when no file was edited", async () => {
    await hook("PostToolUse", { tool_name: "Bash" });
    expect(await nudge()).toBeNull();
  });

  it("asks the agent (not the user) once when files were edited without a declaration", async () => {
    await hook("PostToolUse", { tool_name: "Edit" });
    const out = JSON.parse((await nudge()) ?? "{}") as { decision: string; reason: string };
    expect(out.decision).toBe("block");
    expect(out.reason).toContain("declare_task");
    // 1チャット1回まで
    expect(await nudge()).toBeNull();
  });

  it("does nothing when the agent already declared, or when already continuing from a Stop hook", async () => {
    await hook("PostToolUse", { tool_name: "apply_patch" });
    expect(await nudge({ stop_hook_active: true })).toBeNull();
    await hook("PostToolUse", { tool_name: "mcp__deploycast__declare_task", tool_input: { feature: 2 } });
    expect(await nudge()).toBeNull();
  });

  describe("missing transcript", () => {
    const missing = () => join(tempDir("deploycast-transcript-"), "none.jsonl");
    const warn = async (extra: Record<string, unknown>, env: Record<string, string | undefined> = {}, tool: Tool = "claude-code") =>
      (JSON.parse((await stopNudge(input(extra), { paths, now: () => new Date(clock), env }, tool)) ?? "{}") as { systemMessage?: string; decision?: string })
        .systemMessage ?? null;

    it("tells the user once, from the second turn, when the transcript is not saved", async () => {
      const transcript_path = missing();
      // 1ターン目は、記録がまだ書かれていないだけかもしれない
      expect(await warn({ transcript_path })).toBeNull();
      await hook("UserPromptSubmit", { prompt: "y" });
      expect(await warn({ transcript_path })).toBe(TRANSCRIPT_WARNING);
      await hook("UserPromptSubmit", { prompt: "z" });
      expect(await warn({ transcript_path })).toBeNull();
    });

    it("explains the inherited child session", async () => {
      await hook("UserPromptSubmit", { prompt: "y" });
      expect(await warn({ transcript_path: missing() }, { CLAUDE_CODE_CHILD_SESSION: "1" })).toBe(`${TRANSCRIPT_WARNING}${CHILD_SESSION_HINT}`);
    });

    it("says nothing when the transcript exists, or for Codex", async () => {
      await hook("UserPromptSubmit", { prompt: "y" });
      const saved = missing();
      writeFileSync(saved, "");
      expect(await warn({ transcript_path: saved })).toBeNull();
      expect(await warn({ transcript_path: missing() }, {}, "codex")).toBeNull();
    });

    it("comes together with the nudge to the agent", async () => {
      await hook("UserPromptSubmit", { prompt: "y" });
      await hook("PostToolUse", { tool_name: "Edit" });
      const out = JSON.parse((await stopNudge(input({ transcript_path: missing() }), { paths, now: () => new Date(clock), env: {} }, "claude-code")) ?? "{}") as {
        decision: string;
        systemMessage: string;
      };
      expect(out.decision).toBe("block");
      expect(out.systemMessage).toBe(TRANSCRIPT_WARNING);
    });
  });

  const commit = (msg: string) => {
    writeFileSync(join(repo, "a.txt"), `${msg}\n`);
    execFileSync("git", ["commit", "-q", "-am", msg], { cwd: repo, stdio: "ignore" });
  };

  it("asks whether a declared feature is finished once per new commit, until complete_task is called", async () => {
    await hook("PostToolUse", { tool_name: "mcp__deploycast__declare_task", tool_input: { feature: 2 } });
    await hook("PostToolUse", { tool_name: "Edit" });
    // コミットがまだない：途中なので聞かない
    expect(await nudge()).toBeNull();

    commit("first");
    const out = JSON.parse((await nudge()) ?? "{}") as { decision: string; reason: string };
    expect(out.decision).toBe("block");
    expect(out.reason).toContain("complete_task");
    expect(out.reason).toContain("#2");
    // 同じコミットでは1回だけ。続けさせたターンの Stop でも聞かない
    expect(await nudge()).toBeNull();
    expect(await nudge({ stop_hook_active: true })).toBeNull();

    // まだ途中だった：次のコミットでまた聞く
    commit("second");
    expect(await nudge()).not.toBeNull();

    // 完了を申告したら聞かない
    await hook("PostToolUse", { tool_name: "mcp__deploycast__complete_task", tool_input: { feature: 2 } });
    commit("third");
    expect(await nudge()).toBeNull();

    // 直しで同じ機能にもう一度着手したら、また完了を確かめる
    await hook("PostToolUse", { tool_name: "mcp__deploycast__declare_task", tool_input: { feature: 2 } });
    commit("fix");
    expect(await nudge()).not.toBeNull();
  });
});

describe("hook registration", () => {
  it("adds waiting (non-async) hooks for the context and the nudge, for Claude Code and Codex", () => {
    for (const tool of ["claude-code", "codex"] as const) {
      const next = addHooks({}, paths.binFile, tool) as { hooks: Record<string, { hooks: { command: string; async?: boolean; timeout?: number }[] }[]> };
      const find = (event: string, flag: "--context" | "--nudge") =>
        next.hooks[event]?.flatMap((g) => g.hooks).find((h) => h.command === hookCommand(paths.binFile, event, tool, flag));
      expect(find("SessionStart", "--context")).toMatchObject({ timeout: 5 });
      expect(find("SessionStart", "--context")?.async).toBeUndefined();
      expect(find("Stop", "--nudge")).toMatchObject({ timeout: 5 });
    }
  });
});

describe("AI running time inputs per turn", () => {
  it("measures the time waiting for permission (minus the tool's own run time) and the last hook of an interrupted turn", async () => {
    const { buildTurns } = await import("../src/session.ts");
    const at = (m: number, s = 0) => `2026-10-08T10:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.000Z`;
    const turns = buildTurns([
      { e: "prompt", t: at(0) },
      { e: "toolStart", t: at(1) },
      { e: "ask", t: at(1) },
      // 許可まで 60 秒待ち、ツールが 30 秒動いた
      { e: "tool", t: at(2, 30), ok: true, ms: 30_000 },
      // 並列の2つの許可待ち（10:03〜10:04 と 10:03:30〜10:05）は重ねて数えない
      { e: "ask", t: at(3) },
      { e: "ask", t: at(3, 30) },
      { e: "tool", t: at(4), ok: true },
      { e: "denied", t: at(5) },
      { e: "stop", t: at(6) },
      // 中断したターン：Stop が来ない。最後の hook の時刻を残す
      { e: "prompt", t: at(10) },
      { e: "ask", t: at(11) },
      { e: "toolStart", t: at(12) },
      { e: "prompt", t: at(20) },
    ]);
    expect(turns[0]).toMatchObject({ permissionWaitSeconds: 60 + 120, lastEventAt: at(6), endedAt: at(6) });
    expect(turns[1]).toMatchObject({ permissionWaitSeconds: 60, lastEventAt: at(12), endedAt: null, interrupted: true });
  });
});
