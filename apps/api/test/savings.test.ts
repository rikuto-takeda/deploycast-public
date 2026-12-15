import { describe, expect, it } from "vitest";
import { all, first, run } from "../src/db.ts";
import { computeSavings, type MonthUsage, type Registration } from "../src/domain/savings.ts";
import { hmacSha256Hex } from "../src/lib/crypto.ts";
import { call, grantAccess, ingestJob, seedProject, seedUser, type SeededUser, snapshot, testEnv } from "./helpers.ts";

const M = 1_000_000;
const use = (month: string, api: number, detected: MonthUsage["detected"], tool: MonthUsage["tool"] = "claude-code"): MonthUsage => ({ tool, month, apiMicro: api * M, detected });

let regId = 0;
const reg = (r: Partial<Registration>): Registration => ({ id: ++regId, service: "claude", plan: "claude_pro", monthlyMicroUsd: null, startMonth: null, endMonth: null, ...r });

describe("computeSavings", () => {
  it("adds up every subscription registered for a service, only in the months each was active", () => {
    const s = computeSavings(
      [use("2026-08", 100, "claude_pro"), use("2026-09", 400, "claude_pro"), use("2026-10", 300, null), use("2026-09", 50, null, "codex")],
      [
        // Claude を2つ（Max 5x を8月から、Max 20x を9月から10月まで）と、ChatGPT Plus
        reg({ plan: "claude_max_5x", startMonth: "2026-08" }),
        reg({ plan: "claude_max_20x", startMonth: "2026-09", endMonth: "2026-09" }),
        reg({ service: "chatgpt", plan: "chatgpt_plus" }),
      ],
    );
    // Claude：8月 $100、9月 $100 ＋ $200、10月 $100。ChatGPT：9月 $20。自動で読んだ Claude Pro は使わない
    expect(s).toMatchObject({ kind: "ok", apiMicro: 850 * M, feeMicro: 520 * M, savedMicro: 330 * M, months: 4, since: "2026-08" });
    expect(s.kind === "ok" && s.plans).toEqual([
      { tool: "claude-code", plan: "claude_max_5x" },
      { tool: "codex", plan: "chatgpt_plus" },
    ]);
  });

  it("does not count months before a registered subscription started", () => {
    expect(computeSavings([use("2026-07", 80, null), use("2026-09", 80, null)], [reg({ startMonth: "2026-09" })])).toMatchObject({ months: 1, feeMicro: 20 * M });
  });

  it("adds one full month of the plan for each month with sessions, carrying the last known plan forward", () => {
    const s = computeSavings([use("2026-08", 30, "claude_pro"), use("2026-09", 150, "claude_max_5x"), use("2026-10", 120, null)]);
    // 8月 Pro $20、9月・10月 Max 5x $100（10月は読めなかったので9月のプラン）
    expect(s).toMatchObject({ kind: "ok", apiMicro: 300 * M, feeMicro: 220 * M, savedMicro: 80 * M, months: 3, since: "2026-08" });
    expect(s.kind === "ok" && s.plans).toEqual([{ tool: "claude-code", plan: "claude_max_5x" }]);
  });

  it("skips API months and months before any plan is known, and keeps tools apart", () => {
    const s = computeSavings(
      [use("2026-07", 99, null), use("2026-08", 40, "none"), use("2026-09", 30, "claude_pro"), use("2026-09", 5, "chatgpt_plus", "codex")],
    );
    // Claude Code は9月だけ（+$10）、Codex は9月（−$15）
    expect(s).toMatchObject({ kind: "ok", apiMicro: 35 * M, feeMicro: 40 * M, savedMicro: -5 * M, months: 2 });
  });

  it("asks for a price when the plan has none, and uses the chosen plan or amount over the detected one", () => {
    expect(computeSavings([use("2026-10", 500, "claude_team")])).toEqual({ kind: "needs_price", tools: ["claude-code"] });
    expect(computeSavings([use("2026-10", 500, "claude_team")], [reg({ plan: "custom", monthlyMicroUsd: 150 * M })])).toMatchObject({ savedMicro: 350 * M });
    expect(computeSavings([use("2026-10", 500, "chatgpt_pro", "codex")], [reg({ service: "chatgpt", plan: "chatgpt_pro_200" })])).toMatchObject({ savedMicro: 300 * M });
    expect(computeSavings([])).toEqual({ kind: "none" });
  });
});

const csrfOf = (u: SeededUser) => hmacSha256Hex(u.sessionCookie.replace(/^dc_session=/, ""), "csrf");

describe("subscription savings end to end", () => {
  it("keeps the plan from the CLI, shows the savings on the owner's overview, and lets the plan be changed", async () => {
    const { env } = testEnv();
    const user = await seedUser(env);
    const project = await seedProject(env);
    const hmac = await grantAccess(env, user, project);
    const s1 = snapshot({ repoHmac: hmac, subscription: "claude_pro", startedAt: "2026-10-07T10:00:00.000Z" });
    await ingestJob(env, user, [s1]);
    // 次の送信でプランを読めなかった：前の値を残す
    await ingestJob(env, user, [{ ...s1, subscription: undefined, recordedAt: "2026-10-07T10:10:00.000Z" }]);
    expect((await first<{ subscription: string | null }>(env.DB, "SELECT subscription FROM sessions WHERE id = ?", s1.sessionId))?.subscription).toBe("claude_pro");

    await run(env.DB, "UPDATE sessions SET cost_microusd_equiv = ? WHERE user_id = ?", 50 * M, user.id);
    const get = (path: string) => call(env, path, { headers: { cookie: user.sessionCookie } }).then((r) => r.text());
    const overview = await get(`/p/${project.id}`);
    expect(overview).toContain("節約できました");
    expect(overview).toContain("Claude Pro");

    // 設定で Claude Max 20x と ChatGPT Plus を登録する：Claude は $50 − $200 で高くついている（Codex は使っていないので数えない）
    const settings = await get("/settings");
    expect(settings).toContain("サブスクの料金");
    expect(settings).toContain("PC から読み取ったプラン：Claude CodeはClaude Pro、Codexはまだ読み取れていません");
    expect(settings).toContain("ChatGPT Plus");
    expect(settings).toContain("まだ登録していません");
    const post = (path: string, body: Record<string, string>) =>
      call(env, path, {
        method: "POST",
        redirect: "manual",
        headers: { cookie: user.sessionCookie, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(body).toString(),
      });
    const add = async (body: Record<string, string>) => post("/settings/subscriptions", { csrf: await csrfOf(user), ...body });
    expect((await post("/settings/subscriptions", { csrf: "wrong", plan: "claude:claude_max_20x" })).status).toBe(403);
    expect((await add({ plan: "claude:custom", amount: "-1" })).headers.get("location")).toContain("error=subscription");
    expect((await add({ plan: "claude:chatgpt_plus" })).status).toBe(400);
    expect((await add({ plan: "claude:claude_max_20x", start: "2026-13" })).status).toBe(400);
    expect((await add({ plan: "claude:claude_max_20x" })).headers.get("location")).toContain("saved=subscription");
    expect((await add({ plan: "chatgpt:chatgpt_plus", start: "2026-09" })).headers.get("location")).toContain("saved=subscription");
    expect((await add({ plan: "chatgpt:custom", amount: "3000", currency: "JPY" })).headers.get("location")).toContain("saved=subscription");
    const rows = await all<{ id: number; service: string; plan: string; monthly_amount: number | null; currency: string | null; start_month: string | null }>(
      env.DB,
      "SELECT id, service, plan, monthly_amount, currency, start_month FROM user_subscriptions WHERE user_id = ? ORDER BY id",
      user.id,
    );
    expect(rows.map((r) => [r.service, r.plan, r.monthly_amount, r.currency, r.start_month])).toEqual([
      ["claude", "claude_max_20x", null, null, null],
      ["chatgpt", "chatgpt_plus", null, null, "2026-09"],
      ["chatgpt", "custom", 3000 * M, "JPY", null],
    ]);
    const listed = await get("/settings");
    expect(listed).toContain("Claude Max 20x");
    expect(listed).toContain("2026年9月から契約中");
    expect(await get(`/p/${project.id}`)).toContain("高くついています");

    // ほかの人の登録は変えられない。解約すると今月まで数え、削除すると数えない
    const other = await seedUser(env);
    await call(env, `/settings/subscriptions/${rows[0]?.id}/delete`, {
      method: "POST",
      headers: { cookie: other.sessionCookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ csrf: await csrfOf(other) }).toString(),
    });
    expect((await first<{ removed_at: string | null }>(env.DB, "SELECT removed_at FROM user_subscriptions WHERE id = ?", rows[0]?.id))?.removed_at).toBeNull();
    await post(`/settings/subscriptions/${rows[0]?.id}/end`, { csrf: await csrfOf(user) });
    expect((await first<{ end_month: string | null }>(env.DB, "SELECT end_month FROM user_subscriptions WHERE id = ?", rows[0]?.id))?.end_month).toBe(new Date().toISOString().slice(0, 7));
    await post(`/settings/subscriptions/${rows[0]?.id}/delete`, { csrf: await csrfOf(user) });
    // Claude の登録がなくなったので、自動で読んだ Claude Pro（$20）に戻る：$50 − $20 で節約
    const after = await get(`/p/${project.id}`);
    expect(after).toContain("節約できました");
    expect(after).toContain("Claude Pro");
  });
});
