import { describe, expect, it } from "vitest";
import { first, run } from "../src/db.ts";
import { buildTimelines, dayRange, PROMPT_TIMELINE_CACHE_KEY, type PromptDayRow } from "../src/estimate/prompt-timeline.ts";
import { encrypt } from "../src/lib/crypto.ts";
import { niceTicks, spreadLabels } from "../src/views/admin-prompts.tsx";
import { call, grantAccess, ingestJob, seedProject, seedUser, snapshot, testEnv } from "./helpers.ts";

const row = (r: Partial<PromptDayRow>): PromptDayRow => ({ project_id: "p1", project: "acme/a", feature_id: "f1", day: "2026-10-01", n: 1, rework: 0, ...r });

describe("buildTimelines", () => {
  it("fills missing days, totals unassigned prompts, and orders features by count", () => {
    const names = new Map([
      ["f1", { ordinal: 1, name: "ログイン" }],
      ["f2", { ordinal: 2, name: "退会" }],
    ]);
    const [t] = buildTimelines(
      [
        row({ day: "2026-10-01", n: 2 }),
        row({ day: "2026-10-03", n: 1, rework: 1 }),
        row({ feature_id: "f2", day: "2026-10-03", n: 5 }),
        row({ feature_id: null, day: "2026-10-02", n: 4 }),
      ],
      names,
    );
    expect(t?.days).toEqual(["2026-10-01", "2026-10-02", "2026-10-03"]);
    expect(t?.daily).toEqual([{ n: 2, rework: 0 }, { n: 4, rework: 0 }, { n: 6, rework: 1 }]);
    expect(t?.total).toBe(12);
    expect(t?.unassigned).toBe(4);
    expect(t?.features.map((f) => [f.featureId, f.total, f.cumulative, f.firstDay, f.lastDay])).toEqual([
      ["f2", 5, [0, 0, 5], "2026-10-03", "2026-10-03"],
      ["f1", 3, [2, 2, 3], "2026-10-01", "2026-10-03"],
    ]);
    expect(t?.features[1]?.rework).toBe(1);
  });

  it("orders projects by prompt count", () => {
    const ts = buildTimelines([row({ project_id: "a", project: "x/a", n: 1 }), row({ project_id: "b", project: "x/b", n: 9 })], new Map());
    expect(ts.map((t) => t.project)).toEqual(["x/b", "x/a"]);
  });

  it("walks across month ends", () => {
    expect(dayRange("2026-10-30", "2026-11-02")).toEqual(["2026-10-30", "2026-10-31", "2026-11-01", "2026-11-02"]);
  });
});

describe("chart helpers", () => {
  it("picks round tick steps that reach the maximum", () => {
    expect(niceTicks(0)).toEqual([0]);
    expect(niceTicks(3)).toEqual([0, 1, 2, 3]);
    expect(niceTicks(37)).toEqual([0, 10, 20, 30, 40]);
    expect(niceTicks(180)).toEqual([0, 50, 100, 150, 200]);
  });

  it("keeps line-end labels apart and inside the plot", () => {
    const ys = spreadLabels([100, 101, 102, 250], 16, 10, 240);
    expect(ys[0]).toBe(100);
    expect(ys[1]).toBe(116);
    expect(ys[2]).toBe(132);
    expect(ys[3]).toBe(240);
    expect(spreadLabels([238, 239], 16, 10, 240)).toEqual([224, 240]);
  });
});

describe("/admin/prompts", () => {
  it("shows each project's prompts by day and by feature, in Japan time", async () => {
    const { env: base } = testEnv();
    const admin = await seedUser(base);
    const login = (await first<{ github_login: string }>(base.DB, "SELECT github_login FROM users WHERE id = ?", admin.id))?.github_login ?? "";
    const env: Env = { ...base, ADMIN_GITHUB_USER_IDS: String(admin.githubUserId), ADMIN_GITHUB_LOGINS: login };
    await env.CACHE.delete(PROMPT_TIMELINE_CACHE_KEY);
    const project = await seedProject(env, "acme/prompt-timeline");
    const hmac = await grantAccess(env, admin, project);
    const v = `pv-${project.id}`;
    await run(env.DB, "INSERT INTO wbs_versions (id, project_id, created_at, docs_count, docs_bytes, open_issues_count, model_id, prompt_version, status) VALUES (?, ?, '2026-10-01', 1, 1, 0, 'm', 'p', 'ok')", v, project.id);
    await run(env.DB, "INSERT INTO wbs_features (id, wbs_version_id, project_id, ordinal, name_enc) VALUES (?, ?, ?, 1, ?)", `${v}-1`, v, project.id, await encrypt(env.ENCRYPTION_KEY, "検索機能"));
    const s = snapshot({
      repoHmac: hmac,
      userTurns: 2,
      turns: [
        // 10/7 23:30 UTC は日本時間の 10/8
        { index: 0, startedAt: "2026-10-07T10:00:00.000Z", endedAt: "2026-10-07T10:04:00.000Z" },
        { index: 1, startedAt: "2026-10-07T23:30:00.000Z", endedAt: "2026-10-07T23:34:00.000Z" },
      ],
    });
    await ingestJob(env, admin, [s]);
    for (const [i, after] of [[0, 0], [1, 1]] as const) {
      await run(
        env.DB,
        "INSERT INTO turn_features (session_id, turn_index, project_id, feature_id, method, confidence, after_done, intent, intent_method, recorded_at) VALUES (?, ?, ?, ?, 'mark', 1, ?, NULL, 'unknown', '2026-10-09')",
        s.sessionId,
        i,
        project.id,
        `${v}-1`,
        after,
      );
    }
    const res = await call(env, "/admin/prompts", { redirect: "manual", headers: { cookie: admin.sessionCookie } });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("acme/prompt-timeline");
    expect(html).toContain("#1 検索機能");
    expect(html).toContain("10月7日：1回");
    expect(html).toContain("10月8日：1回（うち手戻り 1回）");
    // ほかの画面の CSS（進捗バーの .bar など）とぶつからないよう、グラフのクラスは pt- で始める
    expect(html).not.toMatch(/class="(bar|hit|grid|ln|series|slot)[" ]/);
    // 回数は KV に置くが、機能の名前は置かない
    const cached = await env.CACHE.get(PROMPT_TIMELINE_CACHE_KEY);
    expect(cached).not.toBeNull();
    expect(cached).not.toContain("検索機能");
  });

  it("is hidden from people who are not the operator", async () => {
    const { env } = testEnv();
    const other = await seedUser(env);
    expect((await call(env, "/admin/prompts", { redirect: "manual", headers: { cookie: other.sessionCookie } })).status).toBe(404);
  });
});
