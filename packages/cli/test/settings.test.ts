import { readFileSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { describe, expect, it } from "vitest";
import { HOOK_EVENTS } from "../src/hook.ts";
import { addHooks, hookCommand, readSettings, removeHooks, writeSettings } from "../src/settings.ts";
import { tempPaths } from "./helpers.ts";

const BIN = "/home/u/.config/deploycast/bin/deploycast.mjs";
const existing = {
  model: "opus",
  hooks: {
    Stop: [{ hooks: [{ type: "command", command: "say done" }] }],
    PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "./guard.sh" }] }],
  },
};

describe("addHooks", () => {
  it("replaces the hooks installed under the old name (atoikura)", () => {
    const legacy = { hooks: { Stop: [{ hooks: [{ type: "command", command: 'node "/home/u/.config/atoikura/bin/atoikura.mjs" hook Stop' }, { type: "command", command: "other-tool" }] }] } };
    const next = addHooks(legacy, BIN) as { hooks: Record<string, { hooks: { command: string }[] }[]> };
    const commands = (next.hooks["Stop"] ?? []).flatMap((g) => g.hooks.map((h) => h.command));
    expect(commands.some((c) => c.includes("atoikura.mjs"))).toBe(false);
    expect(commands).toContain("other-tool");
    expect(commands.some((c) => c.includes("deploycast.mjs"))).toBe(true);
  });

  it("adds an async hook for every event and keeps existing settings", () => {
    const next = addHooks(existing, BIN) as { model: string; hooks: Record<string, { hooks: { command: string; async?: boolean }[] }[]> };
    expect(next.model).toBe("opus");
    // ユーザーの既存の hook は先頭にそのまま残る（DeployCast の分はその後ろに足す）
    expect(next.hooks["PreToolUse"]?.[0]).toEqual(existing.hooks.PreToolUse[0]);
    expect(next.hooks["Stop"]?.[0]?.hooks[0]?.command).toBe("say done");
    for (const event of HOOK_EVENTS) {
      const ours = next.hooks[event]?.flatMap((g) => g.hooks).filter((h) => h.command === hookCommand(BIN, event));
      expect(ours).toHaveLength(1);
      expect(ours?.[0]?.async).toBe(true);
    }
  });

  it("is idempotent", () => {
    const once = addHooks(existing, BIN);
    expect(addHooks(once, BIN)).toEqual(once);
  });

  it("makes Claude Code keep transcripts even when started from another Claude Code", () => {
    const next = addHooks({ env: { FOO: "bar" } }, BIN) as { env: Record<string, string> };
    expect(next.env).toEqual({ FOO: "bar", CLAUDE_CODE_FORCE_SESSION_PERSISTENCE: "1" });
    // ユーザーが決めた値は変えない
    const own = addHooks({ env: { CLAUDE_CODE_FORCE_SESSION_PERSISTENCE: "true" } }, BIN) as { env: Record<string, string> };
    expect(own.env).toEqual({ CLAUDE_CODE_FORCE_SESSION_PERSISTENCE: "true" });
    // Codex には入れない
    expect(addHooks({}, BIN, "codex")).not.toHaveProperty("env");
  });
});

describe("removeHooks", () => {
  it("restores the original settings", () => {
    expect(removeHooks(addHooks(existing, BIN))).toEqual(existing);
  });

  it("drops the hooks key when nothing else was there", () => {
    expect(removeHooks(addHooks({}, BIN))).toEqual({});
  });

  it("keeps the user's other env vars and their own value of the persistence flag", () => {
    expect(removeHooks(addHooks({ env: { FOO: "bar" } }, BIN))).toEqual({ env: { FOO: "bar" } });
    const own = { env: { CLAUDE_CODE_FORCE_SESSION_PERSISTENCE: "true" } };
    expect(removeHooks(addHooks(own, BIN))).toEqual(own);
  });
});

describe("writeSettings", () => {
  it("backs up the original file before writing", () => {
    const { claudeSettings } = tempPaths();
    mkdirSync(dirname(claudeSettings), { recursive: true });
    writeFileSync(claudeSettings, JSON.stringify(existing));
    const backup = writeSettings(claudeSettings, addHooks(readSettings(claudeSettings), BIN), new Date("2026-10-06T00:00:00Z"));
    expect(backup).not.toBeNull();
    expect(JSON.parse(readFileSync(backup ?? "", "utf8"))).toEqual(existing);
    expect(readSettings(claudeSettings)).toEqual(addHooks(existing, BIN));
    expect(statSync(claudeSettings).isFile()).toBe(true);
  });

  it("refuses to overwrite a settings file that is not a JSON object", () => {
    const { claudeSettings } = tempPaths();
    mkdirSync(dirname(claudeSettings), { recursive: true });
    writeFileSync(claudeSettings, "[1,2]");
    expect(() => readSettings(claudeSettings)).toThrow();
  });
});
