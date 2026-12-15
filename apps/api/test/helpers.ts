import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { normalizeRemoteUrl, repoHmac, type SessionSnapshot } from "@deploycast/shared";
import worker from "../src/index.ts";
import { run } from "../src/db.ts";
import { encrypt, hmacSha256Hex, newId, randomToken, sha256Hex } from "../src/lib/crypto.ts";
import { handleJob } from "../src/queue/consumer.ts";
import { rawKey } from "../src/routes/ingest.ts";
import type { Job } from "../src/queue/messages.ts";

/** キューに入れた仕事を、配送せずに手元に集めるための env */
export function testEnv(): { env: Env; jobs: Job[] } {
  const jobs: Job[] = [];
  const queue = {
    send: async (body: Job) => {
      jobs.push(body);
    },
    sendBatch: async (batch: Iterable<{ body: Job }>) => {
      for (const m of batch) jobs.push(m.body);
    },
  } as unknown as Queue;
  return { env: { ...env, JOBS: queue }, jobs };
}

export async function call(e: Env, path: string, init: RequestInit = {}): Promise<Response> {
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(`http://localhost:8787${path}`, init), e, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

export interface SeededUser {
  id: string;
  githubUserId: number;
  repoKey: string;
  apiKey: string;
  apiKeyId: string;
  sessionCookie: string;
}

let githubIds = 1000;

export async function seedUser(e: Env = env): Promise<SeededUser> {
  const id = newId();
  const githubUserId = githubIds++;
  const repoKey = randomToken(32);
  const apiKey = `dc_${randomToken()}`;
  const apiKeyId = newId();
  const sessionToken = randomToken();
  const now = new Date().toISOString();
  await run(
    e.DB,
    "INSERT INTO users (id, github_user_id, github_login, repo_key_enc, created_at) VALUES (?, ?, ?, ?, ?)",
    id,
    githubUserId,
    `user${githubUserId}`,
    await encrypt(e.ENCRYPTION_KEY, repoKey),
    now,
  );
  await run(
    e.DB,
    "INSERT INTO api_keys (id, user_id, device_name, key_hash, scope, created_at) VALUES (?, ?, 'test-mac', ?, 'ingest', ?)",
    apiKeyId,
    id,
    await sha256Hex(apiKey),
    now,
  );
  await run(
    e.DB,
    "INSERT INTO web_sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
    await sha256Hex(sessionToken),
    id,
    now,
    new Date(Date.now() + 3600_000).toISOString(),
  );
  return { id, githubUserId, repoKey, apiKey, apiKeyId, sessionCookie: `dc_session=${sessionToken}` };
}

let repoIds = 5000;

export async function seedProject(e: Env = env, fullName = `acme/repo${repoIds}`) {
  const id = newId();
  const githubRepoId = repoIds++;
  await run(
    e.DB,
    "INSERT OR IGNORE INTO installations (id, account_login, account_type, created_at) VALUES (77, 'acme', 'Organization', ?)",
    new Date().toISOString(),
  );
  await run(
    e.DB,
    `INSERT INTO projects (id, github_repo_id, installation_id, full_name, is_private, path_salt, created_at)
     VALUES (?, ?, 77, ?, 1, 'salt', ?)`,
    id,
    githubRepoId,
    fullName,
    new Date().toISOString(),
  );
  return { id, githubRepoId, fullName };
}

export async function grantAccess(e: Env, user: SeededUser, project: { id: string; fullName: string }): Promise<string> {
  const hmac = await repoHmac(user.repoKey, normalizeRemoteUrl(`https://github.com/${project.fullName}`) ?? "");
  await run(
    e.DB,
    "INSERT INTO user_repo_access (user_id, repo_hmac, project_id, checked_at) VALUES (?, ?, ?, ?)",
    user.id,
    hmac,
    project.id,
    new Date().toISOString(),
  );
  return hmac;
}

export function snapshot(overrides: Partial<SessionSnapshot> = {}): SessionSnapshot {
  return {
    sessionId: newId(),
    toolName: "claude-code",
    toolVersion: "2.1.290",
    modelId: "claude-opus-5-5",
    startedAt: "2026-10-07T10:00:00.000Z",
    endedAt: "2026-10-07T10:05:00.000Z",
    endReason: "prompt_input_exit",
    startSource: "startup",
    repoHmac: null,
    branch: null,
    headCommit: null,
    commits: [],
    filesChanged: 1,
    linesAdded: 10,
    linesDeleted: 2,
    toolCalls: 3,
    toolErrors: 0,
    userTurns: 1,
    usageStatus: "ok",
    usage: [
      {
        modelId: "claude-opus-5-5",
        speed: "standard",
        inferenceGeo: "global",
        inputTokens: 0,
        outputTokens: 1_000_000,
        cacheReadTokens: 0,
        cacheWrite5mTokens: 0,
        cacheWrite1hTokens: 0,
        thinkingTokens: null,
        requests: 4,
      },
    ],
    turns: [{ index: 0, startedAt: "2026-10-07T10:00:00.000Z", endedAt: "2026-10-07T10:04:00.000Z" }],
    modelSwitches: [],
    failures: [],
    recordedAt: "2026-10-07T10:05:00.000Z",
    ...overrides,
  };
}

export async function signedWebhook(e: Env, event: string, payload: unknown): Promise<Response> {
  const body = JSON.stringify(payload);
  return call(e, "/webhooks/github", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-github-event": event,
      "x-github-delivery": newId(),
      "x-hub-signature-256": `sha256=${await hmacSha256Hex(e.GITHUB_WEBHOOK_SECRET, body)}`,
    },
    body,
  });
}

/** テスト用の RSA 鍵（PKCS#8 PEM）。GitHub App の JWT 署名に使う */
export async function testPrivateKeyPem(): Promise<string> {
  const pair = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const der = new Uint8Array((await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer);
  let bin = "";
  for (const b of der) bin += String.fromCharCode(b);
  return `-----BEGIN PRIVATE KEY-----\n${btoa(bin)}\n-----END PRIVATE KEY-----`;
}

/** D1 の全テーブルの中身を文字列にする（タイトルなどが残っていないかの確認用） */
export async function dumpDatabase(e: Env): Promise<string> {
  const tables = (
    await e.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'd1_%'").all<{ name: string }>()
  ).results;
  const parts: string[] = [];
  for (const { name } of tables) parts.push(JSON.stringify((await e.DB.prepare(`SELECT * FROM ${name}`).all()).results));
  return parts.join("\n");
}

/** 収集APIを通さずに、送信データを R2 に置いてキューの処理を走らせる */
export async function ingestJob(e: Env, user: { id: string; apiKeyId: string }, sessions: SessionSnapshot[]): Promise<void> {
  const r2Keys: string[] = [];
  for (const s of sessions) {
    const key = rawKey(user.id, s.sessionId);
    await e.RAW.put(key, JSON.stringify(s), { customMetadata: { recordedAt: s.recordedAt } });
    r2Keys.push(key);
  }
  await handleJob({ type: "ingest", userId: user.id, apiKeyId: user.apiKeyId, r2Keys, receivedAt: new Date().toISOString() }, e);
}
