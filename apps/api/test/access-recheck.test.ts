import { afterEach, describe, expect, it, vi } from "vitest";
import { all, run } from "../src/db.ts";
import { scheduleAccessChecks, syncUserAccess } from "../src/domain/access.ts";
import { encrypt, newId, randomToken, sha256Hex } from "../src/lib/crypto.ts";
import { call, grantAccess, seedProject, seedUser, testEnv } from "./helpers.ts";

afterEach(() => vi.restoreAllMocks());

async function setup() {
  const { env, jobs } = testEnv();
  const user = await seedUser(env);
  const project = await seedProject(env, `me/recheck-${newId().slice(0, 6)}`);
  const hmac = await grantAccess(env, user, project);
  const readKey = `dc_${randomToken()}`;
  await run(env.DB, "INSERT INTO api_keys (id, user_id, device_name, key_hash, scope, created_at, paired_with) VALUES (?, ?, 'mac', ?, 'read', ?, ?)", newId(), user.id, await sha256Hex(readKey), new Date().toISOString(), user.apiKeyId);
  await run(env.DB, "UPDATE users SET gh_refresh_token_enc = ?, gh_refresh_expires_at = ? WHERE id = ?", await encrypt(env.ENCRYPTION_KEY, "ghr_x"), new Date(Date.now() + 86_400_000).toISOString(), user.id);
  const status = async () =>
    (await call(env, "/v1/mcp/status", { method: "POST", headers: { authorization: `Bearer ${readKey}`, "content-type": "application/json" }, body: JSON.stringify({ repoHmac: hmac }) })).status;
  return { env, jobs, user, project, status };
}

/** GitHub を真似る。token：リフレッシュの結果。repos：まだアクセスできるリポジトリ */
function fakeGitHub(token: "ok" | "revoked", repos: { id: number; full_name: string }[]) {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.endsWith("/login/oauth/access_token"))
      return Response.json(token === "ok" ? { access_token: "ghu_x", refresh_token: "ghr_y", refresh_token_expires_in: 15_000_000 } : { error: "bad_refresh_token" });
    if (url.endsWith("/user/installations?per_page=100")) return Response.json({ installations: [{ id: 1, repository_selection: "selected" }] });
    if (url.includes("/user/installations/1/repositories")) return Response.json({ repositories: repos.map((r) => ({ ...r, private: true })) });
    return new Response("not found", { status: 404 });
  });
}

describe("rechecking repository access every day", () => {
  it("queues a check for users whose access was confirmed long ago, but not for fresh, withdrawn, or access-less users", async () => {
    const stale = await setup();
    const { env, jobs } = stale;
    const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
    await run(env.DB, "UPDATE users SET access_synced_at = ? WHERE id = ?", day(2), stale.user.id);
    const fresh = await seedUser(env);
    await grantAccess(env, fresh, stale.project);
    await run(env.DB, "UPDATE users SET access_synced_at = ? WHERE id = ?", new Date().toISOString(), fresh.id);
    const withdrawn = await seedUser(env);
    await grantAccess(env, withdrawn, stale.project);
    await run(env.DB, "UPDATE users SET withdrawn_at = ? WHERE id = ?", day(1), withdrawn.id);
    const none = await seedUser(env);

    await scheduleAccessChecks(env, new Date().toISOString());
    const queued = jobs.flatMap((j) => (j.type === "sync_access" ? [j.userId] : []));
    expect(queued).toContain(stale.user.id);
    for (const id of [fresh.id, withdrawn.id, none.id]) expect(queued).not.toContain(id);
  });

  it("stops showing a repository the user can no longer access on GitHub", async () => {
    const { env, user, status } = await setup();
    expect(await status()).toBe(200);
    fakeGitHub("ok", []);
    await syncUserAccess(env, user.id, new Date().toISOString());
    expect(await status()).toBe(404);
  });

  it("stops showing everything when the GitHub link was revoked or has expired", async () => {
    const revoked = await setup();
    fakeGitHub("revoked", [{ id: revoked.project.githubRepoId, full_name: revoked.project.fullName }]);
    await syncUserAccess(revoked.env, revoked.user.id, new Date().toISOString());
    expect(await revoked.status()).toBe(404);

    const expired = await setup();
    await run(expired.env.DB, "UPDATE users SET gh_refresh_expires_at = ? WHERE id = ?", new Date(Date.now() - 1000).toISOString(), expired.user.id);
    await syncUserAccess(expired.env, expired.user.id, new Date().toISOString());
    expect(await expired.status()).toBe(404);
    expect(await all(expired.env.DB, "SELECT project_id FROM user_repo_access WHERE user_id = ?", expired.user.id)).toEqual([]);
  });

  it("keeps access while GitHub still allows it", async () => {
    const { env, user, project, status } = await setup();
    fakeGitHub("ok", [{ id: project.githubRepoId, full_name: project.fullName }]);
    await syncUserAccess(env, user.id, new Date().toISOString());
    expect(await status()).toBe(200);
  });
});
