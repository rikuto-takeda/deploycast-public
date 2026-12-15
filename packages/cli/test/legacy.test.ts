import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { importLegacyHome } from "../src/legacy.ts";
import { resolvePaths } from "../src/paths.ts";
import { buildSnapshot, eventsPath, recordEvent } from "../src/session.ts";
import { tempDir } from "./helpers.ts";

const ev = (e: string, t: string) => JSON.stringify(e === "start" ? { e, t, source: "startup", model: null, head: null, repoHmac: null } : { e, t });

describe("importing the records kept before the rename (ADR 0028)", () => {
  it("keeps the first half of a session that continued across the rename, without rewriting the current log", () => {
    const root = tempDir();
    const legacy = join(root, "atoikura");
    const paths = resolvePaths({ DEPLOYCAST_HOME: join(root, "deploycast"), ATOIKURA_HOME: legacy, CLAUDE_CONFIG_DIR: join(root, "claude"), CODEX_HOME: join(root, "codex") });
    mkdirSync(join(legacy, "state"), { recursive: true });
    mkdirSync(join(legacy, "outbox"), { recursive: true });
    writeFileSync(join(legacy, "credentials.json"), "{}");
    // 改名をまたいで続いたセッション s1：前半は前の置き場所、後半は今の置き場所
    writeFileSync(join(legacy, "state", "s1.events.jsonl"), [ev("start", "2026-10-08T08:00:00.000Z"), ev("prompt", "2026-10-08T08:01:00.000Z"), ev("stop", "2026-10-08T08:02:00.000Z")].join("\n") + "\n");
    recordEvent(paths.stateDir, "s1", { e: "prompt", t: "2026-10-13T11:11:00.000Z" });
    // 前の置き場所にしかないセッション s2 と、その送信待ち。s1 の送信待ちは古いので写さない
    writeFileSync(join(legacy, "state", "s2.events.jsonl"), ev("start", "2026-10-09T00:00:00.000Z") + "\n");
    writeFileSync(join(legacy, "outbox", "s1.json"), "{}");
    writeFileSync(join(legacy, "outbox", "s2.json"), "{}");
    const before = readFileSync(eventsPath(paths.stateDir, "s1"), "utf8");

    expect(importLegacyHome(paths)).toBe(4);
    // 2回目は何もしない
    expect(importLegacyHome(paths)).toBeNull();

    expect(readFileSync(eventsPath(paths.stateDir, "s1"), "utf8")).toBe(before);
    expect(existsSync(join(paths.stateDir, "s2.events.jsonl"))).toBe(true);
    expect(existsSync(paths.credentials)).toBe(true);
    expect(existsSync(join(paths.outboxDir, "s1.json"))).toBe(false);
    expect(existsSync(join(paths.outboxDir, "s2.json"))).toBe(true);

    // 送るときは、前半から数える：開始は 10月8日、プロンプトは2回
    const snap = buildSnapshot(paths.stateDir, { sessionId: "s1", transcriptPath: null, cwd: null, tool: "claude-code" }, new Date("2026-10-13T12:00:00Z"));
    expect(snap.startedAt).toBe("2026-10-08T08:00:00.000Z");
    expect(snap.turns.map((t) => t.startedAt)).toEqual(["2026-10-08T08:01:00.000Z", "2026-10-13T11:11:00.000Z"]);
    // 会話の記録の場所が分からないときは、使用量 0 ではなく「読めなかった」として送る
    expect(snap.usageStatus).toBe("parse_failed");
  });

  it("does nothing when there was no earlier install", () => {
    const root = tempDir();
    const paths = resolvePaths({ DEPLOYCAST_HOME: join(root, "deploycast"), ATOIKURA_HOME: join(root, "none"), CLAUDE_CONFIG_DIR: join(root, "claude"), CODEX_HOME: join(root, "codex") });
    expect(importLegacyHome(paths)).toBeNull();
    expect(existsSync(join(paths.root, ".legacy-imported"))).toBe(false);
  });
});
