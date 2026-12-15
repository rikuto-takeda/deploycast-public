import { afterEach, describe, expect, it, vi } from "vitest";
import { all, first, run } from "../src/db.ts";
import { encrypt } from "../src/lib/crypto.ts";
import { call, grantAccess, ingestJob, seedProject, seedUser, snapshot, testEnv } from "./helpers.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

async function csrf(e: Env, cookie: string): Promise<string> {
  const html = await (await call(e, "/settings", { headers: { cookie } })).text();
  return /name="csrf" value="([^"]+)"/.exec(html)?.[1] ?? "";
}

describe("dashboard pages", () => {
  it("shows a project only to users with access on GitHub", async () => {
    const { env } = testEnv();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("[]", { status: 200 }));
    const owner = await seedUser(env);
    const stranger = await seedUser(env);
    const project = await seedProject(env);
    await grantAccess(env, owner, project);
    for (const path of ["", "/tasks", "/progress", "/models"]) {
      expect((await call(env, `/p/${project.id}${path}`, { headers: { cookie: owner.sessionCookie } })).status).toBe(200);
      expect((await call(env, `/p/${project.id}${path}`, { headers: { cookie: stranger.sessionCookie } })).status).toBe(404);
    }
    const anon = await call(env, `/p/${project.id}`, { redirect: "manual" });
    expect(anon.headers.get("location")).toContain("/login?next=");
  });

  it("asks to update the CLI once while recent sessions come from a CLI without auto update, and stores the CLI version (ADR 0033)", async () => {
    const { env } = testEnv();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("[]", { status: 200 }));
    const user = await seedUser(env);
    const project = await seedProject(env);
    const hmac = await grantAccess(env, user, project);
    const at = new Date().toISOString();
    const page = async () => (await call(env, `/p/${project.id}`, { headers: { cookie: user.sessionCookie } })).text();
    // 版を送ってこない CLI（0.1.6 まで）
    await ingestJob(env, user, [snapshot({ repoHmac: hmac, startedAt: at, recordedAt: at })]);
    expect(await page()).toContain("npx deploycast@latest init");
    // 同じ PC が更新して、新しいセッションが新しい版で届けば、古いセッションが残っていても出さない
    const later = new Date(Date.now() + 1000).toISOString();
    const s = snapshot({ repoHmac: hmac, startedAt: at, recordedAt: later, cliVersion: "0.1.7" });
    await run(env.DB, "UPDATE sessions SET received_at = ?", at);
    await ingestJob(env, user, [s]);
    expect((await first<{ cli_version: string }>(env.DB, "SELECT cli_version FROM sessions WHERE id = ?", s.sessionId))?.cli_version).toBe("0.1.7");
    expect(await page()).not.toContain("npx deploycast@latest init");
    // もう1台の PC がまだ古い版なら、また出す
    await run(env.DB, "INSERT INTO api_keys (id, user_id, device_name, key_hash, scope, created_at) VALUES ('k2', ?, 'other-pc', 'h2', 'ingest', ?)", user.id, at);
    await ingestJob(env, { id: user.id, apiKeyId: "k2" }, [snapshot({ repoHmac: hmac, startedAt: at, recordedAt: later })]);
    expect(await page()).toContain("npx deploycast@latest init");
  });

  it("renders real numbers from recorded sessions, with features as tasks", async () => {
    const { env } = testEnv();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("[]", { status: 200 }));
    const user = await seedUser(env);
    const project = await seedProject(env);
    const hmac = await grantAccess(env, user, project);
    const now = new Date().toISOString();

    // 要件定義書がまだない：ここまでいくらだけ
    await ingestJob(env, user, [snapshot({ repoHmac: hmac, branch: "login" }), snapshot({ repoHmac: hmac, branch: "search" })]);
    const before = await (await call(env, `/p/${project.id}`, { headers: { cookie: user.sessionCookie } })).text();
    expect(before).toContain("$40.00"); // Opus 5.5 出力 1M トークン × 2 セッション
    expect(before).not.toContain("このペースだと");

    // 機能の一覧（WBS）ができたら、見込みを出す
    await run(
      env.DB,
      `INSERT INTO wbs_versions (id, project_id, created_at, docs_count, docs_bytes, open_issues_count, model_id, prompt_version, status)
       VALUES ('v1', ?, ?, 1, 1000, 0, 'gpt-6.1-sol', 't', 'ok')`,
      project.id,
      now,
    );
    for (const [id, ord, name, branch] of [["f1", 1, "ログイン", "login"], ["f2", 2, "検索", "search"], ["f3", 3, "決済", null]] as const) {
      await run(
        env.DB,
        `INSERT INTO wbs_features (id, wbs_version_id, project_id, ordinal, name_enc, bottomup_tokens_in, bottomup_tokens_out)
         VALUES (?, 'v1', ?, ?, ?, 0, 1000000)`,
        id,
        project.id,
        ord,
        await encrypt(env.ENCRYPTION_KEY, name),
      );
      if (branch !== null) {
        await run(
          env.DB,
          "INSERT INTO branch_feature_links (project_id, branch, feature_id, confidence, model_id, linked_at) VALUES (?, ?, ?, 0.9, 'jev-1.13.0', ?)",
          project.id,
          branch,
          id,
          now,
        );
      }
    }
    const html = await (await call(env, `/p/${project.id}`, { headers: { cookie: user.sessionCookie } })).text();
    expect(html).toContain("このペースだと");
    const tasks = await (await call(env, `/p/${project.id}/tasks`, { headers: { cookie: user.sessionCookie } })).text();
    expect(tasks).toContain("ログイン");
    expect(tasks).toContain("決済");

    // 1クリックで完了に直せる
    const token = await csrf(env, user.sessionCookie);
    const res = await call(env, `/p/${project.id}/features/f1/state`, {
      method: "POST",
      headers: { cookie: user.sessionCookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ csrf: token, state: "done" }).toString(),
      redirect: "manual",
    });
    expect(res.status).toBe(303);
    const f1 = await first<{ user_state: string | null }>(env.DB, "SELECT user_state FROM wbs_features WHERE id = 'f1'");
    expect(f1?.user_state).toBe("done");
  });

  it("lets members enter, change and clear a deadline, keeping the history", async () => {
    const { env } = testEnv();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("[]", { status: 200 }));
    const user = await seedUser(env);
    const stranger = await seedUser(env);
    const project = await seedProject(env);
    await grantAccess(env, user, project);
    const post = async (who: typeof user, body: Record<string, string>) =>
      call(env, `/p/${project.id}/deadline`, {
        method: "POST",
        headers: { cookie: who.sessionCookie, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ csrf: await csrf(env, who.sessionCookie), ...body }).toString(),
        redirect: "manual",
      });
    expect((await post(user, { due: "2026-12-31" })).status).toBe(303);
    expect((await post(user, { due: "2026-02-30" })).status).toBe(400);
    expect((await post(user, { due: "tomorrow" })).status).toBe(400);
    expect((await post(stranger, { due: "2026-11-30" })).status).toBe(404);
    expect((await post(user, { clear: "1" })).status).toBe(303);
    const rows = await all<{ due_on: string | null }>(env.DB, "SELECT due_on FROM project_deadlines WHERE project_id = ? ORDER BY id", project.id);
    expect(rows.map((r) => r.due_on)).toEqual(["2026-12-31", null]);
  });

  it("tells users that requirement documents are looked for once they are pushed", async () => {
    const { env } = testEnv();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("[]", { status: 200 }));
    const user = await seedUser(env);
    const project = await seedProject(env);
    const waiting = await seedProject(env);
    await grantAccess(env, user, project);
    await grantAccess(env, user, waiting);
    await run(
      env.DB,
      "INSERT INTO wbs_versions (id, project_id, created_at, docs_count, docs_bytes, open_issues_count, model_id, prompt_version, status, kind, error_kind) VALUES ('sk', ?, '2026-01-01T00:00:00.000Z', 0, 0, 0, '', 'p', 'skipped', 'initial', 'no_docs')",
      project.id,
    );
    const page = async (id: string) => (await call(env, `/p/${id}/tasks`, { headers: { cookie: user.sessionCookie } })).text();
    expect(await page(project.id)).toContain("既定のブランチに push すると、探して機能の一覧をつくります");
    expect(await page(waiting.id)).toContain("要件定義書は push してください");
    // 探し直している間（queued）も、見つからないときの案内のまま
    await run(env.DB, "INSERT INTO wbs_versions (id, project_id, created_at, docs_count, docs_bytes, open_issues_count, model_id, prompt_version, status, kind) VALUES ('q', ?, '2026-01-02T00:00:00.000Z', 0, 0, 0, '', 'p', 'queued', 'initial')", project.id);
    expect(await page(project.id)).toContain("既定のブランチに push すると");
  });

  it("marks the chosen features done at once, and puts them back to automatic", async () => {
    const { env } = testEnv();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("[]", { status: 200 }));
    const user = await seedUser(env);
    const stranger = await seedUser(env);
    const project = await seedProject(env);
    const other = await seedProject(env);
    await grantAccess(env, user, project);
    await grantAccess(env, user, other);
    await run(env.DB, "INSERT INTO wbs_versions (id, project_id, created_at, docs_count, docs_bytes, open_issues_count, model_id, prompt_version, status) VALUES ('bv', ?, '2026-10-01', 1, 1, 0, 'm', 'p', 'ok')", project.id);
    await run(env.DB, "INSERT INTO wbs_versions (id, project_id, created_at, docs_count, docs_bytes, open_issues_count, model_id, prompt_version, status) VALUES ('bo', ?, '2026-10-01', 1, 1, 0, 'm', 'p', 'ok')", other.id);
    for (const [id, v, pid, ord] of [["b1", "bv", project.id, 1], ["b2", "bv", project.id, 2], ["b3", "bv", project.id, 3], ["bx", "bo", other.id, 1]] as const) {
      await run(env.DB, "INSERT INTO wbs_features (id, wbs_version_id, project_id, ordinal, name_enc) VALUES (?, ?, ?, ?, ?)", id, v, pid, ord, await encrypt(env.ENCRYPTION_KEY, `機能${ord}`));
    }
    const tasks = await (await call(env, `/p/${project.id}/tasks`, { headers: { cookie: user.sessionCookie } })).text();
    expect(tasks).toContain('id="bulk-state"');
    expect(tasks).toContain('form="bulk-state"');
    const post = async (who: typeof user, ids: string[], state: string) => {
      const body = new URLSearchParams({ csrf: await csrf(env, who.sessionCookie), state });
      for (const id of ids) body.append("ids", id);
      return call(env, `/p/${project.id}/features/bulk-state`, {
        method: "POST",
        headers: { cookie: who.sessionCookie, "content-type": "application/x-www-form-urlencoded" },
        body: body.toString(),
        redirect: "manual",
      });
    };
    const states = async () => all<{ id: string; user_state: string | null }>(env.DB, "SELECT id, user_state FROM wbs_features WHERE id IN ('b1', 'b2', 'b3', 'bx') ORDER BY id");
    expect((await post(stranger, ["b1"], "done")).status).toBe(404);
    // ほかのリポジトリの機能（bx）は、ここからは変えられない
    const res = await post(user, ["b1", "b2", "bx"], "done");
    expect(res.headers.get("location")).toBe(`/p/${project.id}/tasks?bulk=done&n=2`);
    expect(await states()).toEqual([
      { id: "b1", user_state: "done" },
      { id: "b2", user_state: "done" },
      { id: "b3", user_state: null },
      { id: "bx", user_state: null },
    ]);
    const after = await (await call(env, res.headers.get("location") ?? "", { headers: { cookie: user.sessionCookie } })).text();
    expect(after).toContain("2件を完了にしました");
    await post(user, ["b2"], "auto");
    expect((await states())[1]).toEqual({ id: "b2", user_state: null });
    expect((await post(user, ["b1"], "delete")).status).toBe(400);
  });

  it("lands on the last viewed project", async () => {
    const { env } = testEnv();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("[]", { status: 200 }));
    const user = await seedUser(env);
    const a = await seedProject(env, "acme/aaa");
    const b = await seedProject(env, "acme/bbb");
    await grantAccess(env, user, a);
    await grantAccess(env, user, b);
    const first1 = await call(env, "/dashboard", { headers: { cookie: user.sessionCookie }, redirect: "manual" });
    expect(first1.headers.get("location")).toBe(`/p/${a.id}`);
    const viewB = await call(env, `/p/${b.id}`, { headers: { cookie: user.sessionCookie } });
    const last = /dc_last_project=[^;]+/.exec(viewB.headers.getSetCookie().join(";"))?.[0] ?? "";
    const again = await call(env, "/dashboard", { headers: { cookie: `${user.sessionCookie}; ${last}` }, redirect: "manual" });
    expect(again.headers.get("location")).toBe(`/p/${b.id}`);
  });
});

describe("top page", () => {
  it("explains the product to everyone and offers the dashboard after login", async () => {
    const { env } = testEnv();
    const anon = await call(env, "/", { redirect: "manual" });
    expect(anon.status).toBe(200);
    const anonHtml = await anon.text();
    expect(anonHtml).toContain("あといくら");
    expect(anonHtml).toContain('class="hero-scene"');
    expect(anonHtml).toContain('id="numbers"');
    expect(anonHtml).toContain(`href="/login?next=%2Fdashboard"`);

    const user = await seedUser(env);
    const res = await call(env, "/", { headers: { cookie: user.sessionCookie }, redirect: "manual" });
    expect(res.status).toBe(200); // ログインしていても説明を見られる（勝手に移動しない）
    const html = await res.text();
    expect(html).toContain("ダッシュボードを開く");
    expect(html).toContain(`href="/dashboard"`);
    expect(html).not.toContain("GitHub ではじめる");
  });

  it("sends logged-out visitors of the dashboard to login", async () => {
    const { env } = testEnv();
    const res = await call(env, "/dashboard", { redirect: "manual" });
    expect(res.headers.get("location")).toBe("/login?next=%2Fdashboard");
  });
});

describe("sidebar repositories", () => {
  it("hides and shows a repository in the sidebar without touching its data", async () => {
    const { env } = testEnv();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("[]", { status: 200 }));
    const user = await seedUser(env);
    const a = await seedProject(env, "acme/aaa");
    const b = await seedProject(env, "acme-corporation/a-very-long-repository-name-for-the-sidebar");
    await grantAccess(env, user, a);
    const hmac = await grantAccess(env, user, b);
    await ingestJob(env, user, [snapshot({ repoHmac: hmac })]);
    const cookie = user.sessionCookie;
    const sidebar = async (path: string) => {
      const html = await (await call(env, path, { headers: { cookie } })).text();
      return /<aside[\s\S]*?<\/aside>/.exec(html)?.[0] ?? "";
    };
    const toggle = (id: string, show: string, token: string) =>
      call(env, `/repos/${id}/sidebar`, {
        method: "POST",
        headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ csrf: token, show }).toString(),
        redirect: "manual",
      });

    // オーナー名は省き、長い名前は1行で省略して全体は title で見せる
    const side = await sidebar(`/p/${a.id}`);
    expect(side).toContain(`title="a-very-long-repository-name-for-the-sidebar"`);
    expect(side).not.toContain("acme-corporation");

    expect((await toggle(b.id, "0", "forged")).status).toBe(403);
    expect((await toggle(b.id, "0", await csrf(env, cookie))).headers.get("location")).toBe("/repos");
    expect(await sidebar(`/p/${a.id}`)).not.toContain(`/p/${b.id}`);
    // 外していても、開いている間はサイドバーに出る
    expect(await sidebar(`/p/${b.id}`)).toContain(`/p/${b.id}`);
    const repos = await (await call(env, "/repos", { headers: { cookie } })).text();
    expect(repos).toContain("サイドバーに出していません");
    // 記録は消えていない
    expect((await first<{ n: number }>(env.DB, "SELECT COUNT(*) AS n FROM sessions WHERE project_id = ?", b.id))?.n).toBe(1);

    await toggle(b.id, "1", await csrf(env, cookie));
    expect(await sidebar(`/p/${a.id}`)).toContain(`/p/${b.id}`);
  });

  it("returns to the page the sidebar was used on, but never to another site", async () => {
    const { env } = testEnv();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("[]", { status: 200 }));
    const user = await seedUser(env);
    const a = await seedProject(env, "acme/aaa");
    await grantAccess(env, user, a);
    const cookie = user.sessionCookie;
    const send = async (back: string) =>
      (
        await call(env, `/repos/${a.id}/sidebar`, {
          method: "POST",
          headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ csrf: await csrf(env, cookie), show: "0", back }).toString(),
          redirect: "manual",
        })
      ).headers.get("location");
    expect(await send(`/p/${a.id}/tasks`)).toBe(`/p/${a.id}/tasks`);
    expect(await send("//evil.example")).toBe("/repos");
    expect(await send("https://evil.example")).toBe("/repos");
    expect(await send("/\\evil.example")).toBe("/repos");
  });

  it("switches screens of a repository in the header, with the account menu at the top right", async () => {
    const { env } = testEnv();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("[]", { status: 200 }));
    const user = await seedUser(env);
    const a = await seedProject(env, "acme/aaa");
    await grantAccess(env, user, a);
    const html = await (await call(env, `/p/${a.id}/progress`, { headers: { cookie: user.sessionCookie } })).text();
    const header = /<header>[\s\S]*?<\/header>/.exec(html)?.[0] ?? "";
    const tabs = /<nav class="gnav"[\s\S]*?<\/nav>/.exec(header)?.[0] ?? "";
    expect(tabs).toContain(`href="/p/${a.id}/tasks"`);
    expect(tabs).toMatch(/aria-current="page"[^>]*>コストと進み具合/);
    const aside = /<aside[\s\S]*?<\/aside>/.exec(html)?.[0] ?? "";
    expect(aside).not.toContain(`/p/${a.id}/tasks`);
    expect(aside).toContain("設定");
    // 右上：自分のアイコンと、ログアウト
    expect(header).toContain("avatars.githubusercontent.com");
    expect(header).toContain('action="/logout"');
    // 設定の画面には切り替えを出さない
    const settings = await (await call(env, "/settings", { headers: { cookie: user.sessionCookie } })).text();
    expect(settings).not.toContain('class="gnav"');
    // ログインしていないトップには、右上にログインを出す
    const top = await (await call(env, "/")).text();
    expect(/<header>[\s\S]*?<\/header>/.exec(top)?.[0]).toContain('href="/login?next=%2Fdashboard"');
  });

  it("does not let a user change the sidebar for a repository they cannot see", async () => {
    const { env } = testEnv();
    const user = await seedUser(env);
    const other = await seedProject(env);
    const res = await call(env, `/repos/${other.id}/sidebar`, {
      method: "POST",
      headers: { cookie: user.sessionCookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ csrf: await csrf(env, user.sessionCookie), show: "0" }).toString(),
    });
    expect(res.status).toBe(404);
  });
});

describe("settings", () => {
  it("saves the currency and shows the automatically updated rate", async () => {
    const { env } = testEnv();
    await env.CACHE.put("fx:usd-jpy", JSON.stringify({ jpyPerUsd: 158.09, rateDate: "2026-10-06", fetchedAt: "2026-10-07T01:00:00Z", source: "frankfurter" }));
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("[]", { status: 200 }));
    const user = await seedUser(env);
    const project = await seedProject(env);
    const hmac = await grantAccess(env, user, project);
    await ingestJob(env, user, [snapshot({ repoHmac: hmac })]); // $20
    const token = await csrf(env, user.sessionCookie);
    const res = await call(env, "/settings", {
      method: "POST",
      headers: { cookie: user.sessionCookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ csrf: token, currency: "JPY", jpyPerUsd: "1" }).toString(), // レートは送っても無視される
      redirect: "manual",
    });
    expect(res.headers.get("location")).toBe("/settings?saved=1");
    const row = await first<{ settings: string }>(env.DB, "SELECT settings FROM users WHERE id = ?", user.id);
    expect(JSON.parse(row?.settings ?? "{}")).toEqual({ currency: "JPY" });
    const page = await (await call(env, "/settings", { headers: { cookie: user.sessionCookie } })).text();
    expect(page).toContain("1ドル＝158.09円で計算しています（10月6日の参考レート");
    expect(page).not.toContain('name="jpyPerUsd"');
    const dash = await (await call(env, `/p/${project.id}`, { headers: { cookie: user.sessionCookie } })).text();
    expect(dash).toContain("¥3,162"); // $20 × 158.09
  });

  it("rejects settings changes without a valid CSRF token", async () => {
    const { env } = testEnv();
    const user = await seedUser(env);
    const res = await call(env, "/settings", {
      method: "POST",
      headers: { cookie: user.sessionCookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ csrf: "forged", currency: "JPY" }).toString(),
    });
    expect(res.status).toBe(403);
  });

  it("disconnects a PC so its key can no longer send", async () => {
    const { env } = testEnv();
    const user = await seedUser(env);
    const other = await seedUser(env);
    const token = await csrf(env, user.sessionCookie);
    const revoke = (id: string) =>
      call(env, `/settings/devices/${id}/revoke`, {
        method: "POST",
        headers: { cookie: user.sessionCookie, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ csrf: token }).toString(),
        redirect: "manual",
      });
    await revoke(other.apiKeyId); // 他人のPCは解除できない
    expect((await first<{ revoked_at: string | null }>(env.DB, "SELECT revoked_at FROM api_keys WHERE id = ?", other.apiKeyId))?.revoked_at).toBeNull();
    await revoke(user.apiKeyId);
    const send = await call(env, "/v1/ingest", {
      method: "POST",
      headers: { authorization: `Bearer ${user.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ schemaVersion: 1, sessions: [snapshot()] }),
    });
    expect(send.status).toBe(401);
  });
});

describe("hourly rate (optional)", () => {
  it("keeps the history of entered hourly rates", async () => {
    const { env } = testEnv();
    const user = await seedUser(env);
    const html = await (await call(env, "/settings", { headers: { cookie: user.sessionCookie } })).text();
    const token = /name="csrf" value="([^"]+)"/.exec(html)?.[1] ?? "";
    expect(html).toContain("あなたの時給（任意）");
    for (const amount of ["3000", "3500"]) {
      await new Promise((r) => setTimeout(r, 5)); // 入力の時刻を分ける（履歴は時刻ごとに1行）
      const res = await call(env, "/settings/hourly-rate", {
        method: "POST",
        headers: { cookie: user.sessionCookie, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ csrf: token, amount, currency: "JPY" }).toString(),
        redirect: "manual",
      });
      expect(res.headers.get("location")).toBe("/settings?saved=rate");
    }
    const rows = await all<{ rate_micro: number; currency: string }>(env.DB, "SELECT rate_micro, currency FROM hourly_rates WHERE user_id = ? ORDER BY rate_micro", user.id);
    expect(rows.map((r) => r.rate_micro / 1_000_000)).toEqual([3000, 3500]);
    const after = await (await call(env, "/settings", { headers: { cookie: user.sessionCookie } })).text();
    expect(after).toContain('value="3500"');
  });
});
