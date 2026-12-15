/**
 * 送信待ちのスナップショット。
 * セッションごとに最新の1件だけを置く（スナップショットは累計なので、古いものは不要）。
 * 送れなかった分は、次に hook が動いたときに再送する。
 */
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { INGEST_SCHEMA_VERSION, type SessionSnapshot } from "@deploycast/shared";
import type { Credentials } from "./credentials.ts";
import { writeFileAtomic } from "./fs-util.ts";

const BATCH = 20;
/**
 * 1回に送る大きさの上限（文字数）。サーバーは本文が 5MB（5,242,880 文字）を超えると 413 で断るので、
 * JSON の外側の分を残して少し下に置く。古いサーバー（1MB）に当たって 413 になっても、次回に再送する
 */
export const MAX_BATCH_CHARS = 4_500_000;

function outboxFile(outboxDir: string, sessionId: string): string {
  return join(outboxDir, `${sessionId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 100)}.json`);
}

export function enqueue(outboxDir: string, snapshot: SessionSnapshot): void {
  writeFileAtomic(outboxFile(outboxDir, snapshot.sessionId), JSON.stringify(snapshot));
}

export function pendingCount(outboxDir: string): number {
  try {
    return readdirSync(outboxDir).filter((f) => f.endsWith(".json")).length;
  } catch {
    return 0;
  }
}

export type FlushResult =
  /** rejected：形式エラーや大きすぎで rejected/ に移した数（送れたものと分けて数える） */
  | { kind: "sent"; count: number; rejected: number }
  | { kind: "empty" }
  | { kind: "unauthorized" }
  | { kind: "rejected"; count: number }
  | { kind: "failed" };

type Loaded = { name: string; raw: string; snapshot: SessionSnapshot };

function moveAside(outboxDir: string, items: Loaded[]): void {
  if (items.length === 0) return;
  const rejectedDir = join(outboxDir, "rejected");
  mkdirSync(rejectedDir, { recursive: true, mode: 0o700 });
  for (const l of items) {
    try {
      renameSync(join(outboxDir, l.name), join(rejectedDir, l.name));
    } catch {
      // 既に消えている
    }
  }
}

/**
 * 送信待ちを送る。
 * - 受け付けられた（2xx）ら、送った後に更新されていないファイルだけを消す
 * - 合計の大きさが MAX_BATCH_CHARS を超えないところで区切って送る（大きすぎると 413 で断られ、同じものを送り続けて後ろが詰まるため）。
 *   1件だけで上限を超えるものは、送っても通らないので rejected/ に移す
 * - 400（形式エラー）はやり直しても通らない。まとめて送ったときは1件ずつ送り直し、断られたものだけを rejected/ に移す
 *   （1件の不備で、ほかのセッションまで捨てないため）
 * - 401/403 はキーが無効。ファイルは残す（再接続すれば送れる）
 * - 通信エラー・5xx はそのまま残して次回に再送する
 */
export async function flush(
  outboxDir: string,
  creds: Credentials,
  options: { fetch?: typeof fetch; timeoutMs?: number } = {},
): Promise<FlushResult> {
  let names: string[];
  try {
    names = readdirSync(outboxDir)
      .filter((f) => f.endsWith(".json"))
      .slice(0, BATCH);
  } catch {
    return { kind: "empty" };
  }
  if (names.length === 0) return { kind: "empty" };

  const loaded: Loaded[] = [];
  const tooLarge: Loaded[] = [];
  let chars = 0;
  for (const name of names) {
    let item: Loaded;
    try {
      const raw = readFileSync(join(outboxDir, name), "utf8");
      item = { name, raw, snapshot: JSON.parse(raw) as SessionSnapshot };
    } catch {
      rmSync(join(outboxDir, name), { force: true });
      continue;
    }
    if (item.raw.length > MAX_BATCH_CHARS) {
      tooLarge.push(item);
      continue;
    }
    if (chars + item.raw.length > MAX_BATCH_CHARS) continue; // 次回に回す
    loaded.push(item);
    chars += item.raw.length + 1;
  }
  moveAside(outboxDir, tooLarge);
  if (loaded.length === 0) return tooLarge.length > 0 ? { kind: "rejected", count: tooLarge.length } : { kind: "empty" };

  const doFetch = options.fetch ?? fetch;
  const post = async (items: Loaded[]): Promise<Response | null> => {
    try {
      return await doFetch(new URL("/v1/ingest", creds.apiUrl), {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${creds.apiKey}` },
        body: JSON.stringify({ schemaVersion: INGEST_SCHEMA_VERSION, sessions: items.map((l) => l.snapshot) }),
        signal: AbortSignal.timeout(options.timeoutMs ?? 5_000),
      });
    } catch {
      return null;
    }
  };
  const removeSent = (items: Loaded[]) => {
    for (const l of items) {
      const path = join(outboxDir, l.name);
      try {
        if (readFileSync(path, "utf8") === l.raw) rmSync(path, { force: true });
      } catch {
        // 既に消えている
      }
    }
  };

  const res = await post(loaded);
  if (res === null) return { kind: "failed" };
  if (res.status === 401 || res.status === 403) return { kind: "unauthorized" };
  if (res.status === 400) {
    if (loaded.length === 1) {
      moveAside(outboxDir, loaded);
      return { kind: "rejected", count: loaded.length + tooLarge.length };
    }
    // どれが不備かわからないので、1件ずつ送り直す
    const sent: Loaded[] = [];
    const bad: Loaded[] = [];
    for (const l of loaded) {
      const r = await post([l]);
      if (r === null || r.status === 401 || r.status === 403 || (!r.ok && r.status !== 400)) break; // 残りは次回
      if (r.status === 400) bad.push(l);
      else sent.push(l);
    }
    removeSent(sent);
    moveAside(outboxDir, bad);
    const rejected = bad.length + tooLarge.length;
    return sent.length > 0 ? { kind: "sent", count: sent.length, rejected } : rejected > 0 ? { kind: "rejected", count: rejected } : { kind: "failed" };
  }
  if (!res.ok) return { kind: "failed" };

  removeSent(loaded);
  return { kind: "sent", count: loaded.length, rejected: tooLarge.length };
}
