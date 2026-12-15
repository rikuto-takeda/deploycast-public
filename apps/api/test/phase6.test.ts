import { afterEach, describe, expect, it, vi } from "vitest";
import { run } from "../src/db.ts";
import { compareModels } from "../src/domain/model-compare.ts";
import { fitRidge, PREDICT_MIN_SAMPLE, predictTokens, trainAndEvaluate, type PredictSample } from "../src/estimate/predict.ts";
import { encrypt } from "../src/lib/crypto.ts";
import { call, grantAccess, seedProject, seedUser, testEnv } from "./helpers.ts";

afterEach(() => vi.restoreAllMocks());

describe("prediction model (log-linear ridge regression)", () => {
  it("recovers a known relation", () => {
    // y = 2 + 3x
    const X = Array.from({ length: 50 }, (_, i) => [1, i / 10]);
    const y = X.map(([, x]) => 2 + 3 * (x ?? 0));
    const [a, b] = fitRidge(X, y, 0);
    expect(a).toBeCloseTo(2, 6);
    expect(b).toBeCloseTo(3, 6);
  });

  it("waits for enough finalized features, then predicts tokens from FP and model and scores the held-out part", () => {
    const sample = (i: number): PredictSample => {
      const fp = 5 + (i % 40);
      const model = i % 2 === 0 ? "claude-opus-5-5" : "claude-sonnet-5-5";
      // トークン ＝ 2万 × FP（Sonnet は 1.5倍）
      return { fp, sp: 3, domain: "ui", model, tokens: 20_000 * fp * (model === "claude-sonnet-5-5" ? 1.5 : 1), finalizedAt: new Date(Date.UTC(2026, 0, 1) + i * 3600_000).toISOString() };
    };
    expect(trainAndEvaluate(Array.from({ length: PREDICT_MIN_SAMPLE - 1 }, (_, i) => sample(i)))).toBeNull();
    const r = trainAndEvaluate(Array.from({ length: PREDICT_MIN_SAMPLE + 50 }, (_, i) => sample(i)));
    expect(r).not.toBeNull();
    expect(r?.testSize).toBe(50);
    expect(r?.mdmre).toBeLessThan(0.05);
    expect(r?.pred25).toBe(1);
    const opus = predictTokens(r!.model, { fp: 10, sp: 3, domain: "ui", model: "claude-opus-5-5", tokens: 0, finalizedAt: "" });
    expect(opus / 200_000).toBeCloseTo(1, 1);
  });
});

describe("model comparison (paid)", () => {
  it("prices the remaining tokens per model with the project's cache mix", async () => {
    const { env } = testEnv();
    const u = await seedUser(env);
    const p = await seedProject(env);
    await run(
      env.DB,
      `INSERT INTO sessions (id, user_id, api_key_id, project_id, tool_name, tool_version, model_id, started_at, files_changed, lines_added, lines_deleted,
         tool_calls, tool_errors, user_turns, usage_status, cost_microusd_equiv, active_seconds, idle_threshold_seconds, failure_count, recorded_at, received_at)
       VALUES (?, ?, ?, ?, 'claude-code', '1', 'claude-opus-5-5', '2026-10-05T00:00:00Z', 0, 0, 0, 0, 0, 1, 'ok', 1, 60, 300, 0, '2026-10-05T00:00:00Z', '2026-10-05T00:00:00Z')`,
      `mc-${p.id}`, u.id, u.apiKeyId, p.id,
    );
    // 入力の 90% がキャッシュの読み込み
    await run(env.DB, "INSERT INTO session_usage (session_id, model_id, speed, tokens_in, tokens_out, tokens_cache_read, tokens_cache_write_5m, tokens_cache_write_1h, requests, cost_microusd) VALUES (?, 'claude-opus-5-5', 'standard', 100000, 1000, 900000, 0, 0, 1, 1)", `mc-${p.id}`);
    const rows = await compareModels(env.DB, p.id, { in: 1_000_000, out: 100_000 }, "2026-10-08T00:00:00Z");
    const opus = rows.find((r) => r.modelId === "claude-opus-5-5");
    // Opus 5.5：入力 0.1×$4 ＋ 0.9×$0.2 ＝ $0.58、出力 0.1M×$20 ＝ $2 → $2.58
    expect(opus).toMatchObject({ remainingMicro: 2_580_000, current: true, basis: "same_tokens" });
    expect(rows.map((r) => r.remainingMicro)).toEqual([...rows.map((r) => r.remainingMicro)].sort((a, b) => a - b));
    expect(rows.some((r) => r.modelId === "claude-haiku-4-5")).toBe(true);
  });

  it("shows the comparison on the models page only with paid features", async () => {
    const { env: base } = testEnv();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("[]", { status: 200 }));
    const u = await seedUser(base);
    const p = await seedProject(base);
    await grantAccess(base, u, p);
    const v = `vp-${p.id}`;
    await run(base.DB, "INSERT INTO wbs_versions (id, project_id, created_at, docs_count, docs_bytes, open_issues_count, model_id, prompt_version, status) VALUES (?, ?, '2026-10-01T00:00:00Z', 1, 1, 0, 'm', 'p', 'ok')", v, p.id);
    await run(base.DB, "INSERT INTO wbs_features (id, wbs_version_id, project_id, ordinal, name_enc, bottomup_tokens_in, bottomup_tokens_out) VALUES (?, ?, ?, 1, ?, 0, 1000)", `${v}-1`, v, p.id, await encrypt(base.ENCRYPTION_KEY, "x"));
    const locked = await (await call({ ...base, PAID_FEATURES_FOR_ALL: "off" }, `/p/${p.id}/models`, { headers: { cookie: u.sessionCookie } })).text();
    // 課金をしない間は、有料機能は画面に出さない（案内も出さない）
    expect(locked).not.toContain("残りを別のモデルで作ったら");
    expect(locked).not.toContain("有料プラン");
    const open = await (await call({ ...base, PAID_FEATURES_FOR_ALL: "on" }, `/p/${p.id}/models`, { headers: { cookie: u.sessionCookie } })).text();
    expect(open).toContain("残りを別のモデルで作ったら");
    expect(open).not.toContain("有料プランの機能です");
    expect(open).not.toContain("みんなの実績からの見積もり"); // 初期値では出さない（ADR 0011）
    await run(base.DB, "UPDATE users SET plan = 'pro' WHERE id = ?", u.id);
    const pro = await (await call({ ...base, PAID_FEATURES_FOR_ALL: "off" }, `/p/${p.id}/models`, { headers: { cookie: u.sessionCookie } })).text();
    expect(pro).toContain("残りを別のモデルで作ったら");
  });
});
