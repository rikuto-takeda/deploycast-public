import { afterEach, describe, expect, it, vi } from "vitest";
import { all, first, run } from "../src/db.ts";
import { sha256Hex } from "../src/lib/crypto.ts";
import { syncUserAccess } from "../src/domain/access.ts";
import { call, ingestJob, seedProject, seedUser, snapshot, testEnv } from "./helpers.ts";
import { normalizeRemoteUrl, repoHmac } from "@deploycast/shared";

afterEach(() => {
  vi.restoreAllMocks();
});

async function authorize(e: Env) {
  const res = await call(e, "/v1/cli/authorize", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ deviceName: "takeriku-mac" }),
  });
  expect(res.status).toBe(200);
  return (await res.json()) as { deviceCode: string; userCode: string; verificationUri: string };
}

const token = (e: Env, deviceCode: string) =>
  call(e, "/v1/cli/token", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ deviceCode }) });

async function csrfFrom(e: Env, cookie: string, code: string): Promise<string> {
  const page = await (await call(e, `/cli/approve?code=${code}`, { headers: { cookie } })).text();
  return /name="csrf" value="([^"]+)"/.exec(page)?.[1] ?? "";
}

describe("CLI connection (browser approval)", () => {
  it("issues an ingest-only key exactly once after approval", async () => {
    const { env } = testEnv();
    const user = await seedUser(env);
    const auth = await authorize(env);
    expect(auth.verificationUri).toContain(`/cli/approve?code=${auth.userCode}`);
    expect((await token(env, auth.deviceCode)).status).toBe(428);

    const page = await call(env, `/cli/approve?code=${auth.userCode}`, { headers: { cookie: user.sessionCookie } });
    const html = await page.text();
    expect(html).toContain("takeriku-mac");
    expect(html).toContain(auth.userCode);

    const csrf = await csrfFrom(env, user.sessionCookie, auth.userCode);
    const approve = await call(env, "/cli/approve", {
      method: "POST",
      headers: { cookie: user.sessionCookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ code: auth.userCode, csrf, decision: "approve" }).toString(),
    });
    expect(approve.status).toBe(200);
    // 接続できた画面から、そのままダッシュボードへ進める
    expect(await approve.text()).toContain('class="button" href="/dashboard"');

    const res = await token(env, auth.deviceCode);
    expect(res.status).toBe(200);
    const issued = (await res.json()) as { apiKey: string; repoKey: string; readKey: string };
    expect(issued.apiKey).toMatch(/^dc_/);
    // MCP 用の読み取り用キーは別に発行し、送信用キーと組にする
    expect(issued.readKey).toMatch(/^dc_/);
    expect(issued.readKey).not.toBe(issued.apiKey);
    const scopes = await all<{ scope: string; paired: number }>(env.DB, "SELECT scope, paired_with IS NOT NULL AS paired FROM api_keys WHERE key_hash IN (?, ?) ORDER BY scope", await sha256Hex(issued.apiKey), await sha256Hex(issued.readKey));
    expect(scopes).toEqual([
      { scope: "ingest", paired: 0 },
      { scope: "read", paired: 1 },
    ]);
    expect(issued.repoKey).toBe(user.repoKey);

    // キー本体は保存されていない
    const stored = await first<{ n: number }>(env.DB, "SELECT COUNT(*) AS n FROM api_keys WHERE key_hash = ?", issued.apiKey);
    expect(stored?.n).toBe(0);
    const key = await first<{ scope: string; device_name: string }>(
      env.DB,
      "SELECT scope, device_name FROM api_keys WHERE user_id = ? AND device_name = 'takeriku-mac'",
      user.id,
    );
    expect(key).toEqual({ scope: "ingest", device_name: "takeriku-mac" });

    // 2回目は受け取れない
    expect((await token(env, auth.deviceCode)).status).toBe(410);

    // 発行されたキーで送信できる
    const ingest = await call(env, "/v1/ingest", {
      method: "POST",
      headers: { authorization: `Bearer ${issued.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ schemaVersion: 1, sessions: [snapshot()] }),
    });
    expect(ingest.status).toBe(202);
  });

  it("requires login and a valid CSRF token to approve", async () => {
    const { env } = testEnv();
    const user = await seedUser(env);
    const auth = await authorize(env);
    const anon = await call(env, `/cli/approve?code=${auth.userCode}`, { redirect: "manual" });
    expect(anon.status).toBe(302);
    expect(anon.headers.get("location")).toContain("/login?next=");

    const forged = await call(env, "/cli/approve", {
      method: "POST",
      headers: { cookie: user.sessionCookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ code: auth.userCode, csrf: "forged", decision: "approve" }).toString(),
    });
    expect(forged.status).toBe(403);
    expect((await token(env, auth.deviceCode)).status).toBe(428);
  });

  it("returns 403 after the user declines and 410 after expiry", async () => {
    const { env } = testEnv();
    const user = await seedUser(env);
    const denied = await authorize(env);
    const csrf = await csrfFrom(env, user.sessionCookie, denied.userCode);
    await call(env, "/cli/approve", {
      method: "POST",
      headers: { cookie: user.sessionCookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ code: denied.userCode, csrf, decision: "deny" }).toString(),
    });
    expect((await token(env, denied.deviceCode)).status).toBe(403);

    const expired = await authorize(env);
    await run(env.DB, "UPDATE device_codes SET expires_at = '2000-01-01T00:00:00.000Z' WHERE user_code = ?", expired.userCode);
    expect((await token(env, expired.deviceCode)).status).toBe(410);
  });
});

describe("login", () => {
  it("rejects a callback whose state does not match", async () => {
    const { env } = testEnv();
    const res = await call(env, "/auth/callback?code=abc&state=evil", { headers: { cookie: "dc_oauth=good|/" } });
    expect(res.status).toBe(400);
  });

  it("only redirects to same-site paths after login", async () => {
    const { env } = testEnv();
    const res = await call(env, "/login?next=//evil.example.com", { redirect: "manual" });
    expect(res.headers.get("location")).toContain("github.com/login/oauth/authorize");
    expect(res.headers.get("set-cookie")).toContain("%7C%2F;"); // next は "/" に置き換わる
  });
});

describe("repository access sync", () => {
  it("records HMACs for accessible repos (including old names) and attaches earlier sessions", async () => {
    const { env } = testEnv();
    const user = await seedUser(env);
    const project = await seedProject(env, "acme/new-name");
    const other = await seedProject(env, "acme/not-mine");
    await run(env.DB, "INSERT INTO repo_aliases (project_id, full_name, valid_from) VALUES (?, 'acme/old-name', '2026-01-01')", project.id);

    // 名前変更前の remote のまま作業したセッション（まだ未登録）
    const oldHmac = await repoHmac(user.repoKey, normalizeRemoteUrl("git@github.com:acme/old-name.git") ?? "");
    const s = snapshot({ repoHmac: oldHmac, branch: "21-rename" });
    await ingestJob(env, user, [s]);

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith("/user/installations?per_page=100")) return Response.json({ installations: [{ id: 77 }] });
      if (url.includes("/user/installations/77/repositories")) {
        return Response.json({ repositories: [{ id: project.githubRepoId, full_name: "Acme/New-Name" }] });
      }
      return new Response("not found", { status: 404 });
    });
    await syncUserAccess(env, user.id, new Date().toISOString(), "ghu_test");

    const rows = await env.DB.prepare("SELECT project_id FROM user_repo_access WHERE user_id = ?").bind(user.id).all<{ project_id: string }>();
    expect(rows.results.map((r) => r.project_id)).toEqual([project.id, project.id]);
    expect(rows.results.some((r) => r.project_id === other.id)).toBe(false);

    const row = await first<{ project_id: string }>(env.DB, "SELECT project_id FROM sessions WHERE id = ?", s.sessionId);
    expect(row?.project_id).toBe(project.id);
    expect(await first(env.DB, "SELECT issue_number, method FROM session_links WHERE session_id = ?", s.sessionId)).toEqual({
      issue_number: 21,
      method: "branch",
    });
  });
});
