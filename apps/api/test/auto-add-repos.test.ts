import { repoHmac } from "@deploycast/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { all, run } from "../src/db.ts";
import { syncUserAccess } from "../src/domain/access.ts";
import { newId } from "../src/lib/crypto.ts";
import { ingestJob, seedUser, snapshot, testEnv } from "./helpers.ts";

afterEach(() => vi.restoreAllMocks());

/** GitHub の API を真似る。selection：App に許可しているリポジトリ（all ならすべて） */
function fakeGitHub(installationId: number, selection: "all" | "selected", repos: { id: number; full_name: string }[]) {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.endsWith("/user/installations?per_page=100")) return Response.json({ installations: [{ id: installationId, repository_selection: selection }] });
    if (url.includes(`/user/installations/${installationId}/repositories`)) return Response.json({ repositories: repos.map((r) => ({ ...r, private: true })) });
    if (url.includes("/access_tokens")) return Response.json({ token: "ghs_x" });
    return new Response("not found", { status: 404 });
  });
}

describe("adding repositories where AI development started (ADR 0031)", () => {
  it("adds a never-registered repository once a session arrives, when all repositories are allowed, and reads the requirements only on the next session", async () => {
    const { env, jobs } = testEnv();
    const user = await seedUser(env);
    const tag = newId().slice(0, 6);
    const installationId = 9000 + Math.floor(Math.random() * 1000);
    const repo = (n: number, name: string) => ({ id: 700000 + Math.floor(Math.random() * 100000) * 10 + n, full_name: `me/${name}-${tag}` });
    const started = repo(1, "started");
    const idle = repo(2, "idle");
    const removed = repo(3, "removed");
    // 自分で外したリポジトリ（一度登録している）
    await run(env.DB, "INSERT OR IGNORE INTO installations (id, account_login, account_type, created_at) VALUES (?, 'me', 'User', 'x')", installationId);
    await run(
      env.DB,
      `INSERT INTO projects (id, github_repo_id, installation_id, full_name, is_private, path_salt, created_at, removed_at) VALUES (?, ?, ?, ?, 1, 's', 'x', 'x')`,
      newId(),
      removed.id,
      installationId,
      removed.full_name,
    );
    const hmac = (r: { full_name: string }) => repoHmac(user.repoKey, `github.com/${r.full_name}`);
    fakeGitHub(installationId, "all", [started, idle, removed]);
    await ingestJob(env, user, [snapshot({ sessionId: `s-${tag}-1`, repoHmac: await hmac(started) }), snapshot({ sessionId: `s-${tag}-2`, repoHmac: await hmac(removed) })]);
    // 知らないリポジトリから届いたので、アクセスの確認を予約する
    expect(jobs.some((j) => j.type === "sync_access")).toBe(true);
    await syncUserAccess(env, user.id, new Date().toISOString(), "ghu_x");

    const projects = await all<{ full_name: string; removed_at: string | null; id: string }>(
      env.DB,
      "SELECT id, full_name, removed_at FROM projects WHERE full_name LIKE ? ORDER BY full_name",
      `%-${tag}`,
    );
    // 使い始めたものだけ足す。外したもの・使っていないものは足さない
    expect(projects.map((p) => [p.full_name, p.removed_at === null])).toEqual([
      [removed.full_name, false],
      [started.full_name, true],
    ]);
    const added = projects.find((p) => p.full_name === started.full_name);
    expect(await all(env.DB, "SELECT id FROM sessions WHERE project_id = ?", added?.id)).toEqual([{ id: `s-${tag}-1` }]);
    // これまでの Issue・PR の取り込みは始めるが、要件定義書の読み込みは、足しただけでは始めない
    expect(jobs).toContainEqual({ type: "backfill", projectId: added?.id });
    expect(await all(env.DB, "SELECT id FROM wbs_versions WHERE project_id = ?", added?.id)).toEqual([]);
    // Claude Code・Codex のセッションがこのリポジトリの記録として届いたら始める
    await ingestJob(env, user, [snapshot({ sessionId: `s-${tag}-3`, repoHmac: await hmac(started) })]);
    expect(await all(env.DB, "SELECT status, kind FROM wbs_versions WHERE project_id = ?", added?.id)).toEqual([{ status: "queued", kind: "initial" }]);
  });

  it("does not add anything when only selected repositories are allowed", async () => {
    const { env } = testEnv();
    const user = await seedUser(env);
    const tag = newId().slice(0, 6);
    const installationId = 9000 + Math.floor(Math.random() * 1000);
    const started = { id: 800000 + Math.floor(Math.random() * 100000), full_name: `me/selected-${tag}` };
    fakeGitHub(installationId, "selected", [started]);
    await ingestJob(env, user, [snapshot({ sessionId: `s-${tag}`, repoHmac: await repoHmac(user.repoKey, `github.com/${started.full_name}`) })]);
    await syncUserAccess(env, user.id, new Date().toISOString(), "ghu_x");
    expect(await all(env.DB, "SELECT id FROM projects WHERE full_name = ?", started.full_name)).toEqual([]);
  });
});
