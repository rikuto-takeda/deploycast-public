import { afterEach, describe, expect, it, vi } from "vitest";
import { all, first, run } from "../src/db.ts";
import { featuresCsv } from "../src/estimate/research-data.ts";
import { encrypt, sha256Hex } from "../src/lib/crypto.ts";
import { call, grantAccess, seedProject, seedUser, type SeededUser, testEnv } from "./helpers.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

async function loginOf(e: Env, u: SeededUser): Promise<string> {
  return (await first<{ github_login: string }>(e.DB, "SELECT github_login FROM users WHERE id = ?", u.id))?.github_login ?? "";
}

/** 運営者を1人決めた env */
async function adminEnv() {
  const { env: base } = testEnv();
  const admin = await seedUser(base);
  const other = await seedUser(base);
  const env: Env = { ...base, ADMIN_GITHUB_USER_IDS: String(admin.githubUserId), ADMIN_GITHUB_LOGINS: await loginOf(base, admin) };
  return { env, admin, other };
}

const get = (env: Env, path: string, u?: SeededUser, init: RequestInit = {}) =>
  call(env, path, { redirect: "manual", ...init, headers: u === undefined ? {} : { cookie: u.sessionCookie } });

describe("operator pages", () => {
  it("are invisible unless both the GitHub ID and login match the configuration", async () => {
    const { env, admin, other } = await adminEnv();
    // 設定がなければ、運営者本人でも見られない
    expect((await get({ ...env, ADMIN_GITHUB_USER_IDS: "" }, "/admin/research", admin)).status).toBe(404);
    expect((await get({ ...env, ADMIN_GITHUB_LOGINS: "" }, "/admin/research", admin)).status).toBe(404);
    // ログイン名だけ一致（名前を取られた場合）／ID だけ一致（名前を変えた場合）は通さない
    expect((await get({ ...env, ADMIN_GITHUB_USER_IDS: "1" }, "/admin/research", admin)).status).toBe(404);
    expect((await get({ ...env, ADMIN_GITHUB_LOGINS: "someone-else" }, "/admin/research", admin)).status).toBe(404);
    // ほかの人・ログインしていない人
    for (const path of ["/admin", "/admin/research", "/admin/ai-usage", "/admin/access", "/admin/research.json", "/admin/research.csv", "/admin/anything"]) {
      expect((await get(env, path, other)).status).toBe(404);
      expect((await get(env, path)).status).toBe(404);
    }
    // 運営者本人
    const res = await get(env, "/admin/research", admin);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("x-robots-tag")).toContain("noindex");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    // 404 でも、ヘッダーは固める
    expect((await get(env, "/admin/research", other)).headers.get("cache-control")).toContain("no-store");
  });

  it("accepts only reads", async () => {
    const { env, admin } = await adminEnv();
    expect((await get(env, "/admin/research", admin, { method: "POST" })).status).toBe(404);
  });

  it("asks the operator to sign in again after 12 hours", async () => {
    const { env, admin } = await adminEnv();
    const token = admin.sessionCookie.split("=")[1] ?? "";
    await run(env.DB, "UPDATE web_sessions SET created_at = ? WHERE token_hash = ?", new Date(Date.now() - 13 * 3600 * 1000).toISOString(), await sha256Hex(token));
    const res = await get(env, "/admin/research?x=1", admin);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`/login?next=${encodeURIComponent("/admin/research?x=1")}`);
  });

  it("records every attempt by signed-in users and shows them", async () => {
    const { env, admin, other } = await adminEnv();
    await get(env, "/admin/research"); // ログインしていない人は記録しない
    await get(env, "/admin/research.json", other);
    await get(env, "/admin/research", admin);
    const rows = await all<{ github_login: string; outcome: string; path: string }>(env.DB, "SELECT github_login, outcome, path FROM admin_audit WHERE user_id IN (?, ?) ORDER BY id", admin.id, other.id);
    expect(rows).toEqual([
      { github_login: await loginOf(env, other), outcome: "denied", path: "/admin/research.json" },
      { github_login: await loginOf(env, admin), outcome: "allowed", path: "/admin/research" },
    ]);
    const html = await (await get(env, "/admin/access", admin)).text();
    expect(html).toContain("拒否（運営者ではない）");
    expect(html).toContain(await loginOf(env, other));
  });

  it("shows estimates and actuals with decrypted feature names, and exports them", async () => {
    const { env, admin } = await adminEnv();
    const p = await seedProject(env);
    await run(env.DB, "INSERT INTO wbs_versions (id, project_id, created_at, docs_count, docs_bytes, open_issues_count, model_id, prompt_version, status) VALUES ('va', ?, '2026-01-01T00:00:00Z', 2, 900, 0, 'gpt-6.1-sol', 'p1', 'ok')", p.id);
    await run(
      env.DB,
      `INSERT INTO wbs_features (id, wbs_version_id, project_id, ordinal, name_enc, domain, fp_ei, fp_eo, fp_eq, fp_ilf, fp_eif, fp_complexity, story_points, completed_at, finalized_at)
       VALUES ('fa', 'va', ?, 1, ?, 'billing', 1, 1, 1, 1, 0, 'average', 3, '2026-03-01T00:00:00Z', '2026-04-01T00:00:00Z')`,
      p.id,
      await encrypt(env.ENCRYPTION_KEY, "請求書のPDF出力"),
    );
    await run(env.DB, "INSERT INTO wbs_features (id, wbs_version_id, project_id, ordinal, name_enc) VALUES ('fb', 'va', ?, 2, ?)", p.id, await encrypt(env.ENCRYPTION_KEY, "=HYPERLINK(\"x\")"));
    await run(
      env.DB,
      `INSERT INTO feature_actuals (feature_id, project_id, sessions, active_seconds, tokens_in, tokens_out, cost_micro, base_tokens_in, base_tokens_out, base_known, first_activity_at, updated_at)
       VALUES ('fa', ?, 2, 3600, 100000, 10000, 2500000, 60000, 6000, 1, '2026-02-01T00:00:00Z', '2026-04-01T00:00:00Z')`,
      p.id,
    );
    // 規模の履歴：最初に AI が出した値（内訳あり）と、差分で書き換えたあとの値
    await run(env.DB, "INSERT INTO wbs_versions (id, project_id, created_at, docs_count, docs_bytes, open_issues_count, model_id, prompt_version, status, kind) VALUES ('vu', ?, '2026-01-05T00:00:00Z', 1, 1, 0, 'm', 'p', 'ok', 'update')", p.id);
    await run(
      env.DB,
      `INSERT INTO wbs_feature_sizes (feature_id, wbs_version_id, recorded_at, source, fp_ei, fp_eo, fp_eq, fp_ilf, fp_eif, fp_complexity, fp, story_points) VALUES
         ('fa', 'va', '2026-01-01T00:00:00Z', 'estimated', 2, 0, 0, 1, 0, 'low', 13, 5),
         ('fa', 'vu', '2026-01-05T00:00:00Z', 'estimated', 1, 1, 1, 1, 0, 'average', 23, 3)`,
    );
    // 着手前の見積もり（使う）と、着手後の見積もり（使わない）
    await run(env.DB, "INSERT INTO feature_estimates (feature_id, method, est_tokens_in, est_tokens_out, before_start, estimated_at) VALUES ('fa', 'bottomup', 80000, 8000, 1, '2026-01-02T00:00:00Z')");
    await run(env.DB, "INSERT INTO feature_estimates (feature_id, method, est_tokens_in, est_tokens_out, before_start, estimated_at) VALUES ('fa', 'bottomup', 1, 1, 1, '2026-02-10T00:00:00Z')");

    const html = await (await get(env, "/admin/research", admin)).text();
    expect(html).toContain("請求書のPDF出力");
    expect(html).toContain("88,000"); // 着手前の見積もり
    expect(html).toContain("100,000"); // 実際の入力
    expect(html).toContain("10,000"); // 実際の出力
    expect(html).toContain("誤差 20%");
    expect(html).toContain("ボトムアップ"); // 当たり具合の表
    expect(html).toMatch(/まだ出せません（あと \d+件。使える機能 \d+／10件）/); // γ が出るまでの残り（計算と同じ条件で数える）
    // 見る順：当たり具合 → 計算式と係数 → リポジトリごと
    expect(html.indexOf('id="acc-h"')).toBeLessThan(html.indexOf('id="gamma-h"'));
    expect(html.indexOf('id="gamma-h"')).toBeLessThan(html.indexOf('id="feat-h"'));

    const csvRes = await get(env, "/admin/research.csv", admin);
    expect(csvRes.headers.get("content-disposition")).toContain("attachment");
    const csv = await csvRes.text();
    expect(csv).toContain("請求書のPDF出力");
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`); // 表計算ソフトで式として動かない
    expect(csv).toMatch(/,80000,8000,/);
    // 今の値（23・3）に続けて、最初に出した値（調整前 FP 13・SP 5・内訳）と、変わった回数
    expect(csv).toContain(",23,B,");
    expect(csv).toContain(",3,13,5,estimated,2026-01-01T00:00:00Z,2,0,0,1,0,low,1,");

    const json = (await (await get(env, "/admin/research.json", admin)).json()) as { features: { name: string; fp: number }[]; scores: { method: string; n: number }[] };
    expect(json.features.find((f) => f.name === "請求書のPDF出力")?.fp).toBe(23);
    const sizes = (json.features as unknown as { name: string; sizes: { fp: number; storyPoints: number; source: string }[] }[]).find((f) => f.name === "請求書のPDF出力")?.sizes;
    expect(sizes?.map((x) => [x.fp, x.storyPoints, x.source])).toEqual([[13, 5, "estimated"], [23, 3, "estimated"]]);
    expect(json.scores).toEqual([expect.objectContaining({ method: "bottomup", n: 1 })]);

    // 書き出しにはリポジトリ名を出さず、匿名のプロジェクトIDにする（運営者の画面はリポジトリ名のまま）
    expect(html).toContain(p.fullName);
    expect(csv).not.toContain(p.fullName);
    const raw = JSON.stringify(json);
    expect(raw).not.toContain(p.fullName);
    expect((json.features as unknown as { project: string }[])[0]?.project).toMatch(/^p_[0-9a-f]{16}$/);
    expect((json as unknown as { developers: { anonId: string }[] }).developers.every((d) => /^u_[0-9a-f]{16}$/.test(d.anonId))).toBe(true);
  });

  it("compares the WBS estimates in money with the actual cost", async () => {
    const { env, admin } = await adminEnv();
    const p = await seedProject(env, "cost/compare");
    await run(env.DB, "INSERT INTO wbs_versions (id, project_id, created_at, docs_count, docs_bytes, open_issues_count, model_id, prompt_version, status) VALUES ('vc', ?, '2026-01-01T00:00:00Z', 1, 1, 0, 'm', 'p', 'ok')", p.id);
    const feature = async (id: string, name: string, done: boolean, actualMicro: number, estMicro: number | null, mainModel: string | null, estimatedAt = "2026-01-02T00:00:00Z") => {
      await run(env.DB, "INSERT INTO wbs_features (id, wbs_version_id, project_id, ordinal, name_enc, completed_at) VALUES (?, 'vc', ?, 1, ?, ?)", id, p.id, await encrypt(env.ENCRYPTION_KEY, name), done ? "2026-03-01T00:00:00Z" : null);
      await run(
        env.DB,
        `INSERT INTO feature_actuals (feature_id, project_id, sessions, active_seconds, tokens_in, tokens_out, cost_micro, base_tokens_in, base_tokens_out, base_known, main_model, first_activity_at, updated_at)
         VALUES (?, ?, 1, 60, 1000, 100, ?, 0, 0, 0, ?, ?, '2026-03-01T00:00:00Z')`,
        id, p.id, actualMicro, mainModel, estimatedAt > "2026-02-01" ? "2099-01-01T00:00:00Z" : "2026-02-01T00:00:00Z",
      );
      await run(env.DB, "INSERT INTO feature_estimates (feature_id, method, est_tokens_in, est_tokens_out, est_cost_micro, before_start, estimated_at) VALUES (?, 'bottomup', 1000000, 0, ?, 1, ?)", id, estMicro, estimatedAt);
    };
    await feature("c1", "完了した機能", true, 2_500_000, 2_000_000, null);
    await feature("c2", "作業中の機能", false, 300_000, 1_000_000, null);
    await feature("c3", "あとから換算した機能", true, 1_000_000, null, "claude-opus-5-5", new Date().toISOString());
    // ACEM（γ×RF）の見積もり：完了した c1 と、作業中の c2
    await run(env.DB, "INSERT INTO feature_estimates (feature_id, method, est_tokens_in, est_tokens_out, est_cost_micro, before_start, estimated_at) VALUES ('c1', 'fp_acem', 1, 1, 2000000, 1, '2026-01-02T00:00:00Z')");
    await run(env.DB, "INSERT INTO feature_estimates (feature_id, method, est_tokens_in, est_tokens_out, est_cost_micro, before_start, estimated_at) VALUES ('c2', 'fp_acem', 1, 1, 700000, 1, '2026-01-02T00:00:00Z')");
    // セッションの利用料 $5.00 のうち、機能に割り当てた $3.80 を除いた $1.20 が一覧にない作業
    const u = await seedUser(env);
    await run(
      env.DB,
      `INSERT INTO sessions (id, user_id, api_key_id, project_id, tool_name, tool_version, model_id, started_at, files_changed, lines_added, lines_deleted,
         tool_calls, tool_errors, user_turns, usage_status, cost_microusd_equiv, active_seconds, idle_threshold_seconds, failure_count, recorded_at, received_at)
       VALUES ('cs', ?, ?, ?, 'claude-code', '1', 'claude-opus-5-5', '2026-02-01T00:00:00Z', 0, 0, 0, 0, 0, 1, 'ok', 5000000, 60, 300, 0, '2026-02-01T00:00:00Z', '2026-02-01T00:00:00Z')`,
      u.id, u.apiKeyId, p.id,
    );

    // プロンプト回数の見積もり（X回）と、その日に使った係数
    await run(env.DB, "INSERT INTO feature_estimates (feature_id, method, est_cost_micro, est_prompts, complexity_class, before_start, estimated_at) VALUES ('c1', 'prompt', 1800000, 6, 'B', 1, '2026-01-02T00:00:00Z')");
    const rates = { prompts: { A: { value: 3, source: "prior", n: 0 }, B: { value: 6.25, source: "actual", n: 12 }, C: { value: 12, source: "prior", n: 0 } }, costPerPromptMicro: 300000, costSource: "project", supervisePerPromptSeconds: 60, superviseSource: "project", aiSecondsPerPrompt: 30 };
    await run(
      env.DB,
      "INSERT INTO forecasts (project_id, as_of, method_version, spent_micro, open_tasks, done_tasks, recorded_at, prompt_rates) VALUES (?, '2026-03-01', 'm', 5000000, 1, 2, '2026-03-01T00:00:00Z', ?)",
      p.id,
      JSON.stringify(rates),
    );
    // このプロジェクトの Opus の入力は 1割が通常・9割がキャッシュの読み込み
    await run(
      env.DB,
      "INSERT INTO session_usage (session_id, model_id, speed, tokens_in, tokens_out, tokens_cache_read, tokens_cache_write_5m, tokens_cache_write_1h, requests, cost_microusd) VALUES ('cs', 'claude-opus-5-5', 'standard', 100000, 0, 900000, 0, 0, 1, 5000000)",
    );

    const html = await (await get(env, "/admin/research", admin)).text();
    const section = html.slice(html.indexOf('id="feat-h"'), html.indexOf('id="count-h"'));
    // 100万トークンの入力を、実績の割合で換算する：0.1 × $4 ＋ 0.9 × $0.20 ＝ $0.58（全部を通常の単価なら $4.00）
    expect(section).toContain("$0.58※");
    expect(section).toContain("完了した機能");
    expect(section).toContain("+$0.50");
    expect(section).toContain("1.25倍");
    expect(section).toContain("途中"); // 作業中は途中の値として出し、合計には入れない
    expect(section).toMatch(/合計（完了・確定 2件）/);
    expect(section).toMatch(/<tr class="unlisted"><td>一覧にない作業<\/td>[\s\S]*?\$1\.20/);
    // リポジトリごとに畳め、畳んだ見出しで ACEM の見積もりと実際を比べる
    const summary = /<details class="proj"><summary>([\s\S]*?)<\/summary>/.exec(section)?.[1] ?? "";
    expect(summary).toContain("cost/compare");
    expect(summary).toContain("ACEM <b>$2.00</b> ／ 実際 <b>$2.50</b>（1.25倍）");
    expect(summary).toContain("完了・確定 1件で比較");
    // リポジトリの中：方法ごとの見積もり（全部・完了分）と実際、式と数値
    expect(section).toContain("方法ごとの見積もりと実際");
    expect(section).toContain("$2.70"); // ACEM の見積もりの全部（完了 $2.00 ＋ 作業中 $0.70）
    expect(section).toContain("計算式と数値");
    expect(section).toContain("AI が答えたトークン数の合計");
    expect(section).toContain("キャッシュの読み込みなので"); // 単価の説明
    // プロンプト回数：指示の合計 × 1回あたり、区分ごとの X回
    expect(section).toContain("指示 合計 6回 × 1回あたり $0.30");
    expect(section).toContain("B 6.3回（12件の平均）");
    const formula = html.slice(html.indexOf('id="gamma-h"'), html.indexOf('id="feat-h"'));
    expect(formula).toContain("X回 ＝ A 3回（仮の値）");
    expect(formula).not.toContain("係数なし</span></td></tr><tr><td>プロンプト回数");
  });

  it("shows gamma per model and the actual tokens and cost per feature", async () => {
    const { env, admin } = await adminEnv();
    const p = await seedProject(env, "gamma/model");
    await run(env.DB, "INSERT INTO wbs_versions (id, project_id, created_at, docs_count, docs_bytes, open_issues_count, model_id, prompt_version, status) VALUES ('vg', ?, '2026-01-01T00:00:00Z', 1, 1, 0, 'm', 'p', 'ok')", p.id);
    await run(env.DB, "INSERT INTO wbs_features (id, wbs_version_id, project_id, ordinal, name_enc, finalized_at) VALUES ('g1', 'vg', ?, 1, ?, '2026-04-01T00:00:00Z')", p.id, await encrypt(env.ENCRYPTION_KEY, "ログイン機能"));
    await run(
      env.DB,
      `INSERT INTO feature_actuals (feature_id, project_id, sessions, active_seconds, tokens_in, tokens_out, cost_micro, base_tokens_in, base_tokens_out, base_known, main_model, first_activity_at, updated_at)
       VALUES ('g1', ?, 2, 3600, 1234567, 76543, 3210000, 0, 0, 0, 'claude-opus-5-5', '2026-02-01T00:00:00Z', '2026-04-01T00:00:00Z')`,
      p.id,
    );
    await run(
      env.DB,
      `UPDATE feature_actuals SET turns = 9, turns_new = 6, turns_human_fix = 2, turns_spec_change = 1, turn_tokens_mean = 85000, turn_tokens_median = 70000,
         turn_tokens_sd = 30000, turn_requests_mean = 7.5, supervise_count = 8, supervise_seconds = 640, supervise_median = 45, supervise_sd = 20,
         lines_added = 420, lines_deleted = 37, lang_lines = '[{"language":"typescript","additions":400,"deletions":30},{"language":"css","additions":20,"deletions":7}]'
       WHERE feature_id = 'g1'`,
    );
    const gamma = (id: string, kind: string, unit: string, key: string, gin: number, rf: number | null) =>
      run(
        env.DB,
        "INSERT INTO gamma_versions (id, kind, unit, group_key, sample_size, gamma_in, gamma_out, rf, cutoff_at, method_version, computed_at) VALUES (?, ?, ?, ?, 12, ?, 1000, ?, '2026-10-01', 'g1', '2026-10-01T00:00:00Z')",
        id, kind, unit, key, gin, rf,
      );
    await gamma("ga", "simple", "fp", "all", 50000, null);
    await gamma("gb", "simple", "fp", "model:claude-opus-5-5", 43210, null);
    await gamma("gc", "acem", "fp", "model:claude-opus-5-5", 20000, 1.75);
    await gamma("gd", "simple", "fp", "domain:auth", 30000, null);
    await gamma("ge", "acem", "fp", "all", 20000, 1.29);
    await run(
      env.DB,
      "INSERT INTO gamma_versions (id, kind, unit, group_key, sample_size, gamma_in, gamma_out, rf, cf, rej_rate, retries, alpha, cutoff_at, method_version, computed_at) VALUES ('gf', 'paper', 'fp', 'all', 12, 30000, 1500, 1.05, 1.5, 0.044, 1.22, 1, '2026-10-01', 'g1', '2026-10-01T00:00:00Z')",
    );

    const html = await (await get(env, "/admin/research", admin)).text();
    const g = html.slice(html.indexOf('id="gamma-h"'), html.indexOf('id="feat-h"'));
    expect(g).toContain("Opus 5.5");
    expect(g).toContain("43,210 ／ 1,000");
    expect(g).toContain("RF 1.75");
    expect(g).toContain("分野別の γ");
    // 独自の ACEM と論文どおりの ACEM を、同じ行で並べる
    expect(g).toContain("独自の ACEM と、論文どおりの ACEM の違い");
    expect(g).toContain("20,000 ／ 1,000");
    expect(g).toContain("30,000 ／ 1,500");
    expect(g).toContain("1 ＋ 4.4% × 1.22");
    expect(g).toContain("α ＝ 1.00");
    const f = html.slice(html.indexOf('id="feat-h"'));
    expect(f).toContain("1,234,567"); // 実際の入力
    expect(f).toContain("76,543"); // 実際の出力
    expect(f).toContain("$3.21");
    // プロンプト・監督時間・行数
    const pr = html.slice(html.indexOf("機能ごとのプロンプト・AI と人の時間・行数"), html.indexOf('id="count-h"'));
    expect(pr).toContain("6／2／1");
    expect(pr).toContain("85,000 ± 30,000");
    expect(pr).toContain("中央値 70,000");
    expect(pr).toContain("7.5");
    expect(pr).toContain("中央値 45秒");
    expect(pr).toContain("合計 10分・8回");
    expect(pr).toContain("+420 / −37");
    expect(pr).toContain("typescript 430、css 27");
    const csv = await (await get(env, "/admin/research.csv", admin)).text();
    expect(csv).toContain("typescript:+400/-30 css:+20/-7");
  });

  it("says the coefficients are waiting to be calculated when enough features are there but no gamma yet", async () => {
    const { env, admin } = await adminEnv();
    const p = await seedProject(env, "pending/gamma");
    await run(env.DB, "INSERT INTO wbs_versions (id, project_id, created_at, docs_count, docs_bytes, open_issues_count, model_id, prompt_version, status) VALUES ('vp', ?, '2026-01-01T00:00:00Z', 1, 1, 0, 'm', 'p', 'ok')", p.id);
    for (let i = 0; i < 10; i++) {
      await run(
        env.DB,
        "INSERT INTO wbs_features (id, wbs_version_id, project_id, ordinal, name_enc, fp_ei, fp_eo, fp_eq, fp_ilf, fp_eif, fp_complexity, story_points, finalized_at) VALUES (?, 'vp', ?, ?, 'x', 1, 1, 1, 1, 0, 'average', 3, '2026-04-01T00:00:00Z')",
        `pg${i}`,
        p.id,
        i + 1,
      );
      await run(
        env.DB,
        `INSERT INTO feature_actuals (feature_id, project_id, sessions, active_seconds, tokens_in, tokens_out, cost_micro, base_tokens_in, base_tokens_out, base_known, updated_at, paper_base_in, cf_sb)
         VALUES (?, ?, 1, 60, 1000, 100, 1, 500, 50, 1, '2026-04-01T00:00:00Z', 300, 300)`,
        `pg${i}`,
        p.id,
      );
    }
    const html = await (await get(env, "/admin/research", admin)).text();
    const formula = html.slice(html.indexOf('id="gamma-h"'), html.indexOf('id="feat-h"'));
    expect(formula).toContain("計算待ち（件数は足りています");
    expect(formula).not.toContain("あと 0件");
    // 論文どおりの SP は、中くらいの機能（FP 20〜40未満）が3件ないと出ない。FP 23 の機能が10件あるので足りている
    expect(formula).not.toContain("中くらいの複雑度（B：FP 20〜40未満）の機能があと");
    // FP を小さくして B の機能をなくすと、本当の理由を出す
    await run(env.DB, "UPDATE wbs_features SET fp_ilf = 0 WHERE project_id = ?", p.id);
    const html2 = await (await get(env, "/admin/research", admin)).text();
    expect(html2.slice(html2.indexOf('id="gamma-h"'), html2.indexOf('id="feat-h"'))).toContain("中くらいの複雑度（B：FP 20〜40未満）の機能があと 3件。今 0／3件");
  });

  it("does not put ACEM estimates next to the actual cost of other features", async () => {
    const { env, admin } = await adminEnv();
    const p = await seedProject(env, "split/actuals");
    await run(env.DB, "INSERT INTO wbs_versions (id, project_id, created_at, docs_count, docs_bytes, open_issues_count, model_id, prompt_version, status) VALUES ('vs', ?, '2026-01-01T00:00:00Z', 1, 1, 0, 'm', 'p', 'ok')", p.id);
    // 作業した機能（ACEM の見積もりなし）と、まだ手を付けていない機能（ACEM の見積もりあり）
    await run(env.DB, "INSERT INTO wbs_features (id, wbs_version_id, project_id, ordinal, name_enc) VALUES ('sw', 'vs', ?, 1, ?)", p.id, await encrypt(env.ENCRYPTION_KEY, "作業した機能"));
    await run(env.DB, "INSERT INTO wbs_features (id, wbs_version_id, project_id, ordinal, name_enc) VALUES ('st', 'vs', ?, 2, ?)", p.id, await encrypt(env.ENCRYPTION_KEY, "未着手の機能"));
    await run(
      env.DB,
      "INSERT INTO feature_actuals (feature_id, project_id, sessions, active_seconds, tokens_in, tokens_out, cost_micro, base_tokens_in, base_tokens_out, base_known, first_activity_at, updated_at) VALUES ('sw', ?, 1, 60, 1000, 100, 5000000, 0, 0, 0, '2026-02-01T00:00:00Z', '2026-02-01T00:00:00Z')",
      p.id,
    );
    await run(env.DB, "INSERT INTO feature_estimates (feature_id, method, est_tokens_in, est_tokens_out, est_cost_micro, before_start, estimated_at) VALUES ('st', 'fp_acem', 1, 1, 2000000, 1, '2026-03-01T00:00:00Z')");
    const html = await (await get(env, "/admin/research", admin)).text();
    const summary = /<details class="proj"><summary><span class="proj-name">split\/actuals[\s\S]*?<\/summary>/.exec(html)?.[0] ?? "";
    expect(summary).toContain("ACEM <b>$2.00</b>");
    expect(summary).toContain("見積もった 1機能の実際はここまで $0.00（手を付けた 0件・完成 0件）");
    expect(summary).toContain("ほかの機能の実際 $5.00");
    expect(summary).not.toContain("ここまでの実際 <b>$5.00</b>");
  });

  it("csv escapes commas and quotes", () => {
    const out = featuresCsv([]);
    expect(out.startsWith("﻿feature_id,project")).toBe(true);
  });
});

describe("AI spend page for the operator", () => {
  it("shows this month's spend against the cap, and the 管理者 tab next to モデル", async () => {
    const { env: e0, admin, other } = await adminEnv();
    const env = { ...e0, AI_MONTHLY_CAP_USD_TOTAL: "30" };
    const p = await seedProject(env);
    await run(env.DB, "INSERT INTO llm_usage (project_id, purpose, model_id, input_tokens, output_tokens, cost_micro, created_at) VALUES (?, 'wbs', 'gpt-6.1-sol', 1000, 100, 12340000, ?)", p.id, new Date().toISOString());
    await run(env.DB, "INSERT INTO llm_usage (project_id, purpose, model_id, input_tokens, output_tokens, cost_micro, created_at) VALUES (?, 'link', 'jev', 10, 1, 1000000, '2020-01-15T00:00:00.000Z')", p.id);

    const html = await (await get(env, "/admin/ai-usage", admin)).text();
    expect(html).toContain("$12.34");
    expect(html).toContain("$30.00");
    expect(html).not.toContain("$13.34"); // 先月以前の分は今月に入れない

    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("[]", { status: 200 }));
    await grantAccess(env, admin, p);
    await grantAccess(env, other, p);
    const adminTabs = await (await get(env, `/p/${p.id}`, admin)).text();
    expect(adminTabs).toMatch(/モデル\s*<\/a>\s*<a[^>]*href="\/admin\/research"[^>]*>\s*管理者/);
    expect(await (await get(env, `/p/${p.id}`, other)).text()).not.toContain("管理者");
    const adminPage = await (await get(env, "/admin/ai-usage", admin)).text();
    expect(adminPage).toMatch(/href="\/admin\/research"[^>]*aria-current="page"[^>]*>\s*管理者|aria-current="page"[^>]*href="\/admin\/research"/);

    expect(await (await get(env, "/settings", admin)).text()).toContain('href="/admin/research"');
    expect(await (await get(env, "/settings", other)).text()).not.toContain("/admin/");
  });
});
