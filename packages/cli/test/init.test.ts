import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readCredentials, writeCredentials } from "../src/credentials.ts";
import { runInit, runUninstall } from "../src/init.ts";
import { readSettings } from "../src/settings.ts";
import { tempDir, tempPaths } from "./helpers.ts";

function server(tokenStatuses: number[], withReadKey = false) {
  const calls: string[] = [];
  const fetchFn = (async (url: string | URL | Request) => {
    const path = new URL(String(url)).pathname;
    calls.push(path);
    if (path === "/v1/cli/authorize") {
      return Response.json({
        deviceCode: "dev-123",
        userCode: "ABCD-EFGH",
        verificationUri: "http://localhost:8787/cli/approve?code=ABCD-EFGH",
        interval: 1,
        expiresIn: 600,
      });
    }
    const status = tokenStatuses.shift() ?? 200;
    return status === 200 ? Response.json({ apiKey: "dc_new", repoKey: "rk_new", ...(withReadKey ? { readKey: "dc_read" } : {}) }) : new Response(null, { status });
  }) as typeof fetch;
  return { calls, fetchFn };
}

function deps(fetchFn: typeof fetch) {
  const paths = tempPaths();
  const self = join(tempDir(), "deploycast.mjs");
  writeFileSync(self, "// bundled cli");
  const opened: string[] = [];
  const printed: string[] = [];
  // 本物の claude・codex の設定を書き換えないように、コマンドは記録するだけにする
  const commands: string[] = [];
  let commandOk = true;
  const runCommand = (cmd: string, args: readonly string[]) => {
    commands.push([cmd, ...args].join(" "));
    return commandOk;
  };
  return {
    paths,
    opened,
    printed,
    commands,
    runCommand,
    failCommands: () => {
      commandOk = false;
    },
    run: () =>
      runInit({
        paths,
        apiUrl: "http://localhost:8787",
        selfPath: self,
        fetch: fetchFn,
        openBrowser: (u) => opened.push(u),
        print: (l) => printed.push(l),
        sleep: async () => {},
        runCommand,
      }),
  };
}

describe("runInit", () => {
  it("waits for approval, stores credentials privately and installs hooks", async () => {
    const { calls, fetchFn } = server([428, 428, 200]);
    const d = deps(fetchFn);
    await d.run();
    expect(calls.filter((c) => c === "/v1/cli/token")).toHaveLength(3);
    expect(d.opened).toEqual(["http://localhost:8787/cli/approve?code=ABCD-EFGH"]);
    expect(readCredentials(d.paths.credentials)).toEqual({ apiKey: "dc_new", repoKey: "rk_new", apiUrl: "http://localhost:8787" });
    expect(statSync(d.paths.credentials).mode & 0o777).toBe(0o600);
    expect(readFileSync(d.paths.binFile, "utf8")).toBe("// bundled cli");
    const settings = readSettings(d.paths.claudeSettings) as { hooks: Record<string, unknown> };
    expect(Object.keys(settings.hooks)).toContain("Stop");

    // 読み取り用キーがなければ MCP は登録しない
    expect(d.commands).toEqual([]);

    runUninstall(d.paths, new Date(), d.runCommand);
    expect(readSettings(d.paths.claudeSettings)).toEqual({});
  });

  it("registers the MCP server for Claude Code (and Codex if present), and removes it on uninstall", async () => {
    const { fetchFn } = server([200], true);
    const d = deps(fetchFn);
    mkdirSync(d.paths.codexHome, { recursive: true });
    await d.run();
    const bin = d.paths.binFile;
    expect(d.commands).toEqual([
      "claude mcp remove deploycast --scope user",
      // 前の名前（atoikura）の登録も消す
      "claude mcp remove atoikura --scope user",
      `claude mcp add --scope user deploycast -- node ${bin} mcp`,
      "codex mcp remove deploycast",
      "codex mcp remove atoikura",
      `codex mcp add deploycast -- node ${bin} mcp`,
    ]);
    expect(d.printed.join("\n")).toContain("MCP サーバーも登録しました");
    // Codex は hooks を信頼するまで動かさないので、その手順を伝える
    expect(d.printed.join("\n")).toContain("/hooks");

    d.commands.length = 0;
    runUninstall(d.paths, new Date(), d.runCommand);
    expect(d.commands).toEqual([
      "claude mcp remove deploycast --scope user",
      "claude mcp remove atoikura --scope user",
      "codex mcp remove deploycast",
      "codex mcp remove atoikura",
    ]);
  });

  it("prints the manual command only when the automatic registration fails", async () => {
    const { fetchFn } = server([200], true);
    const d = deps(fetchFn);
    d.failCommands();
    await d.run();
    expect(d.printed.join("\n")).toContain(`claude mcp add --scope user deploycast -- node ${d.paths.binFile} mcp`);
    expect(d.printed.join("\n")).not.toContain("codex mcp add");
    // Codex がない PC では出さない
    expect(d.printed.join("\n")).not.toContain("/hooks");
  });

  it("fails clearly when the code expires", async () => {
    const { fetchFn } = server([428, 410]);
    const d = deps(fetchFn);
    await expect(d.run()).rejects.toThrow("期限");
    expect(readCredentials(d.paths.credentials)).toBeNull();
  });
});

describe("runInit on a PC that is already connected (ADR 0033)", () => {
  function connected(checkStatus: number) {
    const calls: string[] = [];
    const fetchFn = (async (url: string | URL | Request) => {
      const path = new URL(String(url)).pathname;
      calls.push(path);
      if (path === "/v1/cli/check") return new Response(null, { status: checkStatus });
      if (path === "/v1/cli/authorize")
        return Response.json({ deviceCode: "dev-1", userCode: "ABCD-EFGH", verificationUri: "http://localhost:8787/cli/approve?code=ABCD-EFGH", interval: 1, expiresIn: 600 });
      return Response.json({ apiKey: "dc_new", repoKey: "rk_new", readKey: "dc_read_new" });
    }) as typeof fetch;
    const paths = tempPaths();
    writeCredentials(paths.credentials, { apiKey: "dc_old", repoKey: "rk_old", readKey: "dc_read_old", apiUrl: "http://localhost:8787" });
    const self = join(tempDir(), "deploycast.mjs");
    writeFileSync(self, "// new cli");
    const opened: string[] = [];
    const run = (reconnect = false) =>
      runInit({ paths, apiUrl: "http://localhost:8787", selfPath: self, fetch: fetchFn, openBrowser: (u) => opened.push(u), print: () => {}, sleep: async () => {}, runCommand: () => true, reconnect });
    return { calls, paths, opened, run };
  }

  it("skips the browser approval, keeps the keys, and replaces the binary and hooks", async () => {
    const c = connected(200);
    await c.run();
    expect(c.calls).toEqual(["/v1/cli/check"]);
    expect(c.opened).toEqual([]);
    expect(readCredentials(c.paths.credentials)).toEqual({ apiKey: "dc_old", repoKey: "rk_old", readKey: "dc_read_old", apiUrl: "http://localhost:8787" });
    expect(readFileSync(c.paths.binFile, "utf8")).toBe("// new cli");
    expect(Object.keys((readSettings(c.paths.claudeSettings) as { hooks: Record<string, unknown> }).hooks)).toContain("Stop");
  });

  it("asks for approval again when the keys no longer work, or when --reconnect is given", async () => {
    const revoked = connected(401);
    await revoked.run();
    expect(revoked.opened).toHaveLength(1);
    expect(readCredentials(revoked.paths.credentials)?.apiKey).toBe("dc_new");
    const forced = connected(200);
    await forced.run(true);
    expect(forced.calls).not.toContain("/v1/cli/check");
    expect(forced.opened).toHaveLength(1);
  });
});
