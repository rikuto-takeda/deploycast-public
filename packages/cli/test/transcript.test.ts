import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { emptyCursor, readTranscript, usageStatus } from "../src/transcript.ts";
import { assistantLine, tempDir, userLine } from "./helpers.ts";

function setup(lines: string[]): string {
  const dir = tempDir();
  const path = join(dir, "s-1.jsonl");
  writeFileSync(path, lines.map((l) => `${l}\n`).join(""));
  return path;
}

describe("readTranscript", () => {
  it("dedupes split lines of the same API response by message.id", () => {
    const path = setup([
      userLine(),
      assistantLine({ id: "msg_1", input: 10, output: 5 }),
      assistantLine({ id: "msg_1", input: 10, output: 5 }),
      assistantLine({ id: "msg_1", input: 10, output: 5 }),
      assistantLine({ id: "msg_2", input: 20, output: 7 }),
    ]);
    const cursor = emptyCursor();
    readTranscript(path, cursor);
    const usage = Object.values(cursor.usage);
    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({ modelId: "claude-opus-5-5", inputTokens: 30, outputTokens: 12, requests: 2 });
    expect(cursor.toolVersion).toBe("2.1.290");
    expect(usageStatus(cursor)).toBe("ok");
  });

  it("reads incrementally and does not double count on re-read", () => {
    const path = setup([assistantLine({ id: "msg_1", output: 5 })]);
    const cursor = emptyCursor();
    readTranscript(path, cursor);
    appendFileSync(path, `${assistantLine({ id: "msg_1", output: 5 })}\n${assistantLine({ id: "msg_2", output: 3 })}\n`);
    readTranscript(path, cursor);
    readTranscript(path, cursor);
    expect(Object.values(cursor.usage)[0]?.outputTokens).toBe(8);
  });

  it("leaves a half-written last line for the next read", () => {
    const path = setup([assistantLine({ id: "msg_1", output: 5 })]);
    const full = assistantLine({ id: "msg_2", output: 3 });
    appendFileSync(path, full.slice(0, 40));
    const cursor = emptyCursor();
    readTranscript(path, cursor);
    expect(Object.values(cursor.usage)[0]?.outputTokens).toBe(5);
    appendFileSync(path, `${full.slice(40)}\n`);
    readTranscript(path, cursor);
    expect(Object.values(cursor.usage)[0]?.outputTokens).toBe(8);
    expect(cursor.unrecognized).toBe(0);
  });

  it("includes subagent transcripts and keeps models separate", () => {
    const path = setup([assistantLine({ id: "msg_1", model: "claude-opus-5-5", output: 5 })]);
    const subDir = join(path.replace(/\.jsonl$/, ""), "subagents");
    mkdirSync(subDir, { recursive: true });
    writeFileSync(join(subDir, "agent-a.jsonl"), `${assistantLine({ id: "msg_9", model: "claude-haiku-4-5", output: 2 })}\n`);
    const cursor = emptyCursor();
    readTranscript(path, cursor);
    const byModel = Object.fromEntries(Object.values(cursor.usage).map((u) => [u.modelId, u.outputTokens]));
    expect(byModel).toEqual({ "claude-opus-5-5": 5, "claude-haiku-4-5": 2 });
  });

  it("skips <synthetic> messages", () => {
    const path = setup([assistantLine({ id: "msg_1", model: "<synthetic>", output: 99 })]);
    const cursor = emptyCursor();
    readTranscript(path, cursor);
    expect(cursor.usage).toEqual({});
    expect(usageStatus(cursor)).toBe("ok");
  });

  it("splits cache writes by TTL and keeps thinking tokens and speed", () => {
    const path = setup([assistantLine({ id: "m", write5m: 7, write1h: 11, thinking: 4, speed: "fast" })]);
    const cursor = emptyCursor();
    readTranscript(path, cursor);
    expect(Object.values(cursor.usage)[0]).toMatchObject({
      cacheWrite5mTokens: 7,
      cacheWrite1hTokens: 11,
      thinkingTokens: 4,
      speed: "fast",
      inferenceGeo: "global",
    });
  });

  it("falls back to the total cache write when the TTL breakdown is missing", () => {
    const line = JSON.parse(assistantLine({ id: "m", write5m: 0, write1h: 0 })) as { message: { usage: Record<string, unknown> } };
    delete line.message.usage["cache_creation"];
    line.message.usage["cache_creation_input_tokens"] = 33;
    const path = setup([JSON.stringify(line)]);
    const cursor = emptyCursor();
    readTranscript(path, cursor);
    expect(Object.values(cursor.usage)[0]).toMatchObject({ cacheWrite5mTokens: 33, cacheWrite1hTokens: 0 });
  });

  it("marks partial / parse_failed when assistant lines have an unexpected shape", () => {
    const broken = JSON.stringify({ type: "assistant", version: "9.0.0", message: { model: "x", tokens: { in: 1 } } });
    const partial = emptyCursor();
    readTranscript(setup([assistantLine({ id: "m" }), broken]), partial);
    expect(usageStatus(partial)).toBe("partial");

    const failed = emptyCursor();
    readTranscript(setup([broken, broken]), failed);
    expect(usageStatus(failed)).toBe("parse_failed");
  });

  it("treats a missing transcript as parse_failed", () => {
    const cursor = emptyCursor();
    readTranscript(join(tempDir(), "missing.jsonl"), cursor);
    expect(usageStatus(cursor)).toBe("parse_failed");
  });

  it("never stores message content in the cursor", () => {
    const path = setup([userLine(), assistantLine({ id: "m" })]);
    const cursor = emptyCursor();
    readTranscript(path, cursor);
    const serialized = JSON.stringify(cursor);
    expect(serialized).not.toContain("SECRET-ASSISTANT-TEXT");
    expect(serialized).not.toContain("SECRET-USER-PROMPT");
  });
});
