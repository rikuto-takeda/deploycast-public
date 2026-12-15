import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { SessionSnapshot } from "@deploycast/shared";
import { enqueue, flush, MAX_BATCH_CHARS } from "../src/outbox.ts";
import { tempDir } from "./helpers.ts";

const creds = { apiKey: "dc", repoKey: "k", apiUrl: "http://localhost:8787" };
const snap = (id: string) => ({ sessionId: id, recordedAt: "2026-10-06T00:00:00Z" }) as SessionSnapshot;
const respond = (status: number) => (async () => new Response(null, { status })) as unknown as typeof fetch;
const files = (dir: string) => readdirSync(dir).filter((f) => f.endsWith(".json"));

describe("flush", () => {
  it("deletes sent snapshots on 2xx", async () => {
    const dir = tempDir();
    enqueue(dir, snap("a"));
    enqueue(dir, snap("b"));
    expect(await flush(dir, creds, { fetch: respond(202) })).toEqual({ kind: "sent", count: 2, rejected: 0 });
    expect(files(dir)).toEqual([]);
  });

  it("keeps only the latest snapshot per session", () => {
    const dir = tempDir();
    enqueue(dir, snap("a"));
    enqueue(dir, { ...snap("a"), recordedAt: "2026-10-06T01:00:00Z" });
    expect(files(dir)).toHaveLength(1);
  });

  it("keeps snapshots on 401 and 5xx", async () => {
    const dir = tempDir();
    enqueue(dir, snap("a"));
    expect((await flush(dir, creds, { fetch: respond(401) })).kind).toBe("unauthorized");
    expect((await flush(dir, creds, { fetch: respond(503) })).kind).toBe("failed");
    expect(files(dir)).toHaveLength(1);
  });

  it("moves snapshots aside on 400 so they do not block the queue", async () => {
    const dir = tempDir();
    enqueue(dir, snap("a"));
    expect(await flush(dir, creds, { fetch: respond(400) })).toEqual({ kind: "rejected", count: 1 });
    expect(files(dir)).toEqual([]);
    expect(files(join(dir, "rejected"))).toHaveLength(1);
  });

  it("on 400 for a batch, resends one by one and moves aside only the snapshots the server rejects", async () => {
    const dir = tempDir();
    enqueue(dir, snap("good1"));
    enqueue(dir, snap("bad"));
    enqueue(dir, snap("good2"));
    const fetch = (async (_url: unknown, init: { body: string }) => {
      const ids = (JSON.parse(init.body) as { sessions: { sessionId: string }[] }).sessions.map((x) => x.sessionId);
      return new Response(null, { status: ids.includes("bad") ? 400 : 202 });
    }) as unknown as typeof globalThis.fetch;
    expect(await flush(dir, creds, { fetch })).toEqual({ kind: "sent", count: 2, rejected: 1 });
    expect(files(dir)).toEqual([]);
    expect(files(join(dir, "rejected"))).toEqual(["bad.json"]);
  });

  it("splits batches by size so the server never answers 413, and moves aside a single snapshot that can never fit", async () => {
    const dir = tempDir();
    const pad = "x".repeat(Math.floor(MAX_BATCH_CHARS / 2));
    enqueue(dir, { ...snap("a"), branch: pad } as SessionSnapshot);
    enqueue(dir, { ...snap("b"), branch: pad } as SessionSnapshot);
    enqueue(dir, { ...snap("huge"), branch: "x".repeat(MAX_BATCH_CHARS) } as SessionSnapshot);
    const sizes: number[] = [];
    const fetch = (async (_url: unknown, init: { body: string }) => {
      sizes.push(init.body.length);
      return new Response(null, { status: init.body.length > 5 * 1024 * 1024 ? 413 : 202 });
    }) as unknown as typeof globalThis.fetch;
    expect(await flush(dir, creds, { fetch })).toEqual({ kind: "sent", count: 1, rejected: 1 });
    expect(files(join(dir, "rejected"))).toEqual(["huge.json"]);
    expect(await flush(dir, creds, { fetch })).toEqual({ kind: "sent", count: 1, rejected: 0 });
    expect(files(dir)).toEqual([]);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(5 * 1024 * 1024);
  });
});
