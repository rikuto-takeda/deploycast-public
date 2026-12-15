import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { normalizeRemoteUrl, repoHmac } from "@deploycast/shared";
import { describe, expect, it } from "vitest";
import { writeCredentials } from "../src/credentials.ts";
import { handleRpc } from "../src/mcp.ts";
import { tempDir, tempPaths } from "./helpers.ts";

function repo(): string {
  const dir = tempDir("deploycast-mcp-");
  const run = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "ignore" });
  run("init", "-q", "-b", "main");
  run("remote", "add", "origin", "git@github.com:me/app.git");
  writeFileSync(join(dir, "a.txt"), "x\n");
  return dir;
}

describe("MCP server over stdio (JSON-RPC)", () => {
  it("answers initialize and lists the four tools", async () => {
    const deps = { paths: tempPaths(), cwd: repo() };
    const init = await handleRpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } }, deps);
    expect(init).toMatchObject({ id: 1, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "deploycast" } } });
    expect(await handleRpc({ jsonrpc: "2.0", method: "notifications/initialized" }, deps)).toBeNull();
    const list = (await handleRpc({ jsonrpc: "2.0", id: 2, method: "tools/list" }, deps)) as { result: { tools: { name: string }[] } };
    expect(list.result.tools.map((t) => t.name)).toEqual(["get_status", "list_tasks", "declare_task", "complete_task"]);
    expect(await handleRpc({ jsonrpc: "2.0", id: 3, method: "nope" }, deps)).toMatchObject({ error: { code: -32601 } });
  });

  it("calls the API with the read key and the repository's hash, never the repository name", async () => {
    const paths = tempPaths();
    writeCredentials(paths.credentials, { apiKey: "dc_ingest", readKey: "dc_read", repoKey: "k", apiUrl: "http://localhost:8787" });
    const calls: { url: string; auth: string | null; body: string }[] = [];
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), auth: new Headers(init?.headers).get("authorization"), body: String(init?.body) });
      return Response.json({ ok: true, task: 3 });
    }) as typeof fetch;
    const res = (await handleRpc(
      { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "complete_task", arguments: { feature: 3, task_type: "feature", domain: "auth" } } },
      { paths, cwd: repo(), fetch: fakeFetch },
    )) as { result: { content: { text: string }[]; isError?: boolean } };
    expect(res.result.isError).toBeUndefined();
    expect(calls[0]?.url).toBe("http://localhost:8787/v1/mcp/complete");
    expect(calls[0]?.auth).toBe("Bearer dc_read");
    const body = JSON.parse(calls[0]?.body ?? "{}");
    expect(body).toEqual({ repoHmac: await repoHmac("k", normalizeRemoteUrl("git@github.com:me/app.git") ?? ""), feature: 3, taskType: "feature", domain: "auth" });
    expect(calls[0]?.body).not.toContain("me/app");
  });

  it("explains what to do when the PC is not connected", async () => {
    const res = (await handleRpc({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "get_status", arguments: {} } }, { paths: tempPaths(), cwd: repo() })) as {
      result: { content: { text: string }[]; isError: boolean };
    };
    expect(res.result.isError).toBe(true);
    expect(res.result.content[0]?.text).toContain("npx deploycast init");
  });
});
