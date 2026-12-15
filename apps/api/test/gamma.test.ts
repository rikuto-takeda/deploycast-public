import { describe, expect, it } from "vitest";
import { all, run } from "../src/db.ts";
import { featureActuals } from "../src/estimate/actuals.ts";
import { computeGammas, computePaperGammas, costOf, evaluateEstimates, gammaProgress, inputMixOf, median, pickInputMix, MIN_SAMPLE, refreshGammaAndEstimates, scoreEstimates, type SampleFeature } from "../src/estimate/gamma.ts";
import { seedProject, testEnv } from "./helpers.ts";

const NOW = "2026-12-01T00:00:00.000Z";

function sample(n: number, over: Partial<SampleFeature> = {}): SampleFeature[] {
  return Array.from({ length: n }, (_, i) => ({
    domain: "ui",
    mainModel: "claude-opus-5-5",
    fp: 10,
    sp: 5,
    tokensIn: 100_000 * (i + 1),
    tokensOut: 10_000 * (i + 1),
    baseTokensIn: 50_000 * (i + 1),
    baseTokensOut: 5_000 * (i + 1),
    baseKnown: true,
    ...over,
  }));
}

describe("gamma (tokens per function point)", () => {
  it("collects data only until enough features are finalized", () => {
    expect(computeGammas(sample(MIN_SAMPLE - 1))).toEqual([]);
  });

  it("uses medians, and separates simple and ACEM gammas with a rework factor", () => {
    const rows = computeGammas(sample(MIN_SAMPLE));
    const simple = rows.find((r) => r.kind === "simple" && r.unit === "fp" && r.groupKey === "all");
    const acem = rows.find((r) => r.kind === "acem" && r.unit === "fp" && r.groupKey === "all");
    // 入力：10万〜100万 ÷ 10 FP の中央値 ＝ 5.5万
    expect(simple).toMatchObject({ sampleSize: 10, gammaIn: 55_000, gammaOut: 5_500, rf: null });
    // 1回目の作業は半分なので、γ も半分、RF ＝ 2
    expect(acem).toMatchObject({ gammaIn: 27_500, gammaOut: 2_750, rf: 2 });
  });

  it("counts the features each gamma can use with the same rules as the calculation", () => {
    // 1回目の作業が分からない・1回目のトークンが0・FP がない機能は ACEM に使えない。トークンがない機能はどちらにも使えない
    const mixed = [
      ...sample(MIN_SAMPLE - 2),
      ...sample(1, { baseKnown: false }),
      ...sample(1, { baseTokensOut: 0 }),
      ...sample(1, { fp: 0 }),
      ...sample(1, { tokensOut: 0 }),
    ];
    const n = (kind: string, unit: string) => gammaProgress(mixed).find((p) => p.kind === kind && p.unit === unit)?.n;
    expect([n("simple", "fp"), n("acem", "fp"), n("simple", "sp"), n("acem", "sp")]).toEqual([MIN_SAMPLE, MIN_SAMPLE - 2, MIN_SAMPLE + 1, MIN_SAMPLE - 1]);
    const rows = computeGammas(mixed).filter((r) => r.groupKey === "all");
    // 件数が足りたものだけ計算され、件数は数えた値と同じ
    expect(rows.map((r) => [r.kind, r.unit, r.sampleSize])).toEqual([
      ["simple", "fp", MIN_SAMPLE],
      ["simple", "sp", MIN_SAMPLE + 1],
    ]);
  });

  it("prices estimated input tokens with the cache mix of the actual usage", () => {
    const at = "2026-10-30T00:00:00.000Z";
    // claude-opus-5-5：入力 $4、キャッシュの読み込み $0.20、出力 $20（100万トークンあたり）
    expect(costOf(1_000_000, 0, "claude-opus-5-5", at)).toBe(4_000_000);
    const mix = inputMixOf({ plain: 100_000, cacheRead: 900_000, write5m: 0, write1h: 0 });
    // 1割を通常、9割をキャッシュの読み込みの単価で：0.1 × $4 ＋ 0.9 × $0.20 ＝ $0.58
    expect(costOf(1_000_000, 0, "claude-opus-5-5", at, mix)).toBe(580_000);
    expect(costOf(0, 1_000_000, "claude-opus-5-5", at, mix)).toBe(20_000_000); // 出力は変わらない
  });

  it("uses the project's own cache mix when it has enough usage, then all projects, then none", () => {
    const t = (plain: number, cacheRead: number) => ({ plain, cacheRead, write5m: 0, write1h: 0 });
    const totals = new Map([
      ["p1|m", t(500_000, 500_000)],
      ["p2|m", t(10, 10)],
      ["|m", t(100_000, 1_900_000)],
    ]);
    expect(pickInputMix(totals, "p1", "m")?.cacheRead).toBe(0.5);
    expect(pickInputMix(totals, "p2", "m")?.cacheRead).toBe(0.95); // 少なすぎるので全プロジェクト
    expect(pickInputMix(totals, "p1", "other")).toBeNull();
    expect(pickInputMix(totals, "p1", null)).toBeNull();
  });

  it("computes the paper's ACEM: gamma from sums, RF = 1 + r × n, CF = 1 + α × mean position, and SP weighted by complexity", () => {
    const paper = { baseIn: 30_000, rejOutputs: 10, rejEpisodes: 1, rejRetries: 2, cfSxy: 1, cfSxx: 0.5, cfSx: 0.5, cfSb: 1, cfSegments: 1 };
    // FP 10（A）と FP 30（B）を半分ずつ
    const fs = [...sample(MIN_SAMPLE / 2, { fp: 10, sp: 2, paper }), ...sample(MIN_SAMPLE / 2, { fp: 30, sp: 4, paper: { ...paper, baseIn: 90_000 } })].map((f) => ({ ...f, baseTokensOut: 1_000 }));
    const rows = computePaperGammas(fs);
    const fp = rows.find((r) => r.unit === "fp" && r.groupKey === "all");
    // γ ＝ 合計 ÷ 合計：(5 × 30,000 ＋ 5 × 90,000) ÷ (5 × 10 ＋ 5 × 30) ＝ 3,000。出力は 10,000 ÷ 200 ＝ 50
    expect(fp).toMatchObject({ kind: "paper", sampleSize: MIN_SAMPLE, gammaIn: 3_000, gammaOut: 50 });
    // r ＝ 10 ÷ 100、n ＝ 20 ÷ 10 → RF ＝ 1.2。α ＝ 10 ÷ 5 ＝ 2、位置の平均（元の入力で重み付け）5 ÷ 10 ＝ 0.5 → CF ＝ 2
    expect(fp?.rf).toBeCloseTo(1.2);
    expect(fp?.cf).toBeCloseTo(2);
    expect(fp?.paper).toMatchObject({ rejRate: 0.1, retries: 2, alpha: 2 });
    // SP：中くらい（B：FP 30）だけで γ ＝ 90,000 ÷ 4。A は元のトークンの平均の比 31,000 ÷ 91,000 を掛ける
    const sp = rows.filter((r) => r.unit === "sp");
    expect(sp.find((r) => r.groupKey === "all")?.gammaIn).toBeCloseTo(22_500);
    expect(sp.find((r) => r.groupKey === "class:A")?.gammaIn).toBeCloseTo(22_500 * (31_000 / 91_000));
    expect(sp.find((r) => r.groupKey === "class:B")?.gammaIn).toBeCloseTo(22_500);
    // 元のトークンの記録がない機能は使わない
    expect(computePaperGammas(fs.map((f) => ({ ...f, paper: null })))).toEqual([]);
  });

  it("fits the context factor on token amounts, so a tiny segment with a huge ratio does not dominate", () => {
    // 区間 a：元の入力 1,000、入力 301,000（比 301 倍）、位置 1。区間 b：元の入力 1,000,000、入力 2,000,000（比 2 倍）、位置 1
    const seg = (b: number, t: number, x: number) => ({ cfSxy: x * b * (t - b), cfSxx: (x * b) ** 2, cfSx: x * b, cfSb: b });
    const a = seg(1_000, 301_000, 1);
    const b = seg(1_000_000, 2_000_000, 1);
    const paper = (s: ReturnType<typeof seg>) => ({ baseIn: 1, rejOutputs: 1, rejEpisodes: 0, rejRetries: 0, cfSegments: 1, ...s });
    const fs = [...sample(1, { paper: paper(a) }), ...sample(MIN_SAMPLE - 1, { paper: paper(b) })];
    const cf = computePaperGammas(fs).find((r) => r.unit === "fp")?.cf ?? 0;
    // 比の平均なら α は 30 を超えるが、量で当てると大きい区間（2 倍）にほぼ合う
    expect(cf).toBeGreaterThan(1.9);
    expect(cf).toBeLessThan(2.1);
  });

  it("shrinks small groups toward the overall gamma", () => {
    const rows = computeGammas([...sample(MIN_SAMPLE), ...sample(2, { domain: "payment", tokensIn: 1_000_000, tokensOut: 100_000 })]);
    const all_ = rows.find((r) => r.kind === "simple" && r.unit === "fp" && r.groupKey === "all");
    const pay = rows.find((r) => r.kind === "simple" && r.unit === "fp" && r.groupKey === "domain:payment");
    expect(pay?.sampleSize).toBe(2);
    // グループだけなら 10万。2件しかないので全体の値に大きく寄る
    expect(pay!.gammaIn).toBeGreaterThan(all_!.gammaIn);
    expect(pay!.gammaIn).toBeLessThan(100_000);
  });

  it("scores estimates with MMRE, MdMRE and PRED(25)", () => {
    const s = scoreEstimates([
      { method: "fp_simple", estimate: 100, actual: 100 },
      { method: "fp_simple", estimate: 150, actual: 100 },
      { method: "fp_simple", estimate: 80, actual: 100 },
    ]);
    expect(s[0]).toMatchObject({ method: "fp_simple", n: 3, pred25: 2 / 3 });
    expect(s[0]?.mmre).toBeCloseTo((0 + 0.5 + 0.2) / 3);
    expect(s[0]?.mdmre).toBeCloseTo(0.2);
    expect(median([3, 1, 2, 4])).toBe(2.5);
  });
});

describe("feature actuals", () => {
  it("splits first-pass tokens from turns with rejection signals", () => {
    const input = {
      project: { id: "p", fullName: "a/b" },
      now: NOW,
      plan: "ready" as const,
      features: [{ id: "f1", ordinal: 1, name: "x", estTokensIn: 1, estTokensOut: 1, userState: null, userStateAt: null }],
      sessions: [{ id: "s1", startedAt: NOW, costMicro: 1, activeSeconds: 60, failed: false, branch: "b", issueNumber: null, prNumber: null }],
      usage: [],
      sessionCommits: [],
      commitLinks: [],
      branchLinks: [{ branch: "b", featureId: "f1" }],
      taskLinks: [],
      issues: [],
      milestones: [],
    };
    const usage = [{ session_id: "s1", model_id: "m", tokens_in: 100, tokens_out: 30, tokens_cache_read: 900, tokens_cache_write_5m: 0, tokens_cache_write_1h: 0, cost_microusd: 1 }];
    const turn = (interrupted: number, tin: number, tout: number) => ({ session_id: "s1", interrupted, tools_not_completed: 0, auto_denials: 0, tokens_in: tin, tokens_out: tout, tokens_cache_read: 0, tokens_cache_write: 0 });
    const [a] = featureActuals(input, usage, [turn(0, 600, 20), turn(1, 400, 10)]);
    expect(a).toMatchObject({ tokensIn: 1000, tokensOut: 30, baseTokensIn: 600, baseTokensOut: 20, baseKnown: true, mainModel: "m", rework: null });
  });

  it("counts rewritten lines against the feature that wrote them, split by who rewrote them", () => {
    const session = (id: string, startedAt: string, branch: string) => ({
      id, startedAt, costMicro: 0, activeSeconds: 0, failed: false, branch, issueNumber: null, prNumber: null,
    });
    const feature = (id: string) => ({ id, ordinal: 1, name: id, estTokensIn: 1, estTokensOut: 1, userState: null, userStateAt: null });
    const input = {
      project: { id: "p", fullName: "a/b" },
      now: NOW,
      plan: "ready" as const,
      features: [feature("f1"), feature("f2")],
      // s1・s2 は f1、s3 は f2。s1b は s1 を resume したセッション（同じコミット c1 を含む）
      sessions: [session("s1", "2026-10-01T00:00:00Z", "b1"), session("s1b", "2026-10-01T05:00:00Z", "b1"), session("s2", "2026-10-03T00:00:00Z", "b1"), session("s3", "2026-10-04T00:00:00Z", "b2")],
      usage: [],
      sessionCommits: [
        { sessionId: "s1", sha: "c1" }, { sessionId: "s1", sha: "c1x" }, { sessionId: "s1b", sha: "c1" },
        { sessionId: "s2", sha: "c2" }, { sessionId: "s3", sha: "c3" }, { sessionId: "s3", sha: "c4" },
      ],
      commitLinks: [],
      branchLinks: [{ branch: "b1", featureId: "f1" }, { branch: "b2", featureId: "f2" }],
      taskLinks: [],
      issues: [],
      milestones: [],
    };
    const stats = [
      { session_id: "s1", sha: "c1", lines_added: 100 },
      { session_id: "s1b", sha: "c1", lines_added: 100 },
      { session_id: "s1", sha: "c1x", lines_added: 20 },
      { session_id: "s2", sha: "c2", lines_added: 30 },
      { session_id: "s3", sha: "c3", lines_added: 50 },
      { session_id: "s3", sha: "c4", lines_added: 5 },
    ];
    const rework = [
      { session_id: "s1", sha: "c1x", origin_sha: "c1", lines: 4 }, // 同じセッション
      { session_id: "s2", sha: "c2", origin_sha: "c1", lines: 6 }, // 同じ機能の別のセッション
      { session_id: "s3", sha: "c3", origin_sha: "c2", lines: 7 }, // 別の機能
      { session_id: "s3", sha: "c4", origin_sha: "c3", lines: 2 }, // f2 の中の書き直し
      { session_id: "s3", sha: "c3", origin_sha: "unknown", lines: 9 }, // 機能が決まらない元のコミットは数えない
    ];
    const byId = new Map(featureActuals(input, [], [], stats, rework).map((a) => [a.featureId, a.rework]));
    expect(byId.get("f1")).toEqual({ linesWritten: 150, sameSession: 4, sameFeature: 6, other: 7 });
    expect(byId.get("f2")).toEqual({ linesWritten: 55, sameSession: 2, sameFeature: 0, other: 0 });
  });
});

describe("estimating unstarted features and evaluating them", () => {
  it("estimates only features that have not started, and evaluates finalized ones", async () => {
    const { env } = testEnv();
    const p = await seedProject(env);
    await run(env.DB, "INSERT INTO wbs_versions (id, project_id, created_at, docs_count, docs_bytes, open_issues_count, model_id, prompt_version, status) VALUES ('v', ?, '2026-01-01', 1, 1, 0, 'm', 'p', 'ok')", p.id);
    // 確定した機能 10 件（実績あり）＋ まだ着手していない機能 1 件
    for (let i = 0; i < 11; i++) {
      const done = i < 10;
      await run(
        env.DB,
        `INSERT INTO wbs_features (id, wbs_version_id, project_id, ordinal, name_enc, domain, fp_ei, fp_eo, fp_eq, fp_ilf, fp_eif, fp_complexity, story_points, completed_at, finalized_at)
         VALUES (?, 'v', ?, ?, 'x', 'ui', 1, 1, 1, 1, 0, 'average', 3, ?, ?)`,
        `f${i}`,
        p.id,
        i + 1,
        done ? "2026-10-01T00:00:00Z" : null,
        done ? "2026-10-31T00:00:00Z" : null,
      );
      if (done) {
        await run(
          env.DB,
          `INSERT INTO feature_actuals (feature_id, project_id, sessions, active_seconds, tokens_in, tokens_out, cost_micro, base_tokens_in, base_tokens_out, base_known, first_activity_at, updated_at,
             paper_base_in, rej_outputs, rej_episodes, rej_retries, cf_sxy, cf_sxx, cf_sx, cf_sb, cf_segments)
           VALUES (?, ?, 1, 60, 230000, 23000, 1, 115000, 11500, 1, '2026-09-20T00:00:00Z', ?, 46000, 10, 1, 1, 0.25, 0.25, 0.5, 1, 1)`,
          `f${i}`,
          p.id,
          NOW,
        );
        // 着手前に出していた見積もり（実績どおり）
        await run(
          env.DB,
          "INSERT INTO feature_estimates (feature_id, method, est_tokens_in, est_tokens_out, before_start, estimated_at) VALUES (?, 'bottomup', 230000, 23000, 1, '2026-09-01T00:00:00Z')",
          `f${i}`,
        );
      }
    }
    const r = await refreshGammaAndEstimates(env.DB, NOW);
    expect(r.versions).toBeGreaterThan(0);
    const est = await all<{ feature_id: string; method: string; est_tokens_in: number; rf: number | null; cf: number | null }>(
      env.DB,
      "SELECT feature_id, method, est_tokens_in, rf, cf FROM feature_estimates WHERE feature_id = 'f10' ORDER BY method",
    );
    // FP ＝ 4+5+4+10 ＝ 23。γ_in ＝ 23万 ÷ 23 ＝ 1万
    // 論文どおり：γ_in ＝ 46,000 ÷ 23 ＝ 2,000、RF ＝ 1 ＋ (10 ÷ 100) × 1 ＝ 1.1、α ＝ 2.5 ÷ 2.5 ＝ 1・位置の平均 5 ÷ 10 ＝ 0.5 → CF ＝ 1.5
    expect(est).toEqual([
      { feature_id: "f10", method: "fp_acem", est_tokens_in: 230_000, rf: 2, cf: null },
      { feature_id: "f10", method: "fp_acem_paper", est_tokens_in: Math.round(23 * 2_000 * 1.1 * 1.5), rf: expect.closeTo(1.1) as unknown as number, cf: 1.5 },
      { feature_id: "f10", method: "fp_simple", est_tokens_in: 230_000, rf: null, cf: null },
      { feature_id: "f10", method: "sp", est_tokens_in: Math.round(3 * (230_000 / 3)), rf: null, cf: null },
      // SP：すべて中くらい（B）なので CW ＝ 1
      { feature_id: "f10", method: "sp_acem_paper", est_tokens_in: Math.round(3 * (46_000 / 3) * 1.1 * 1.5), rf: expect.closeTo(1.1) as unknown as number, cf: 1.5 },
    ]);
    // もう一度実行しても、γ が変わらなければ見積もりは増えない
    expect((await refreshGammaAndEstimates(env.DB, NOW)).estimates).toBe(0);
    const scores = await evaluateEstimates(env.DB);
    expect(scores).toEqual([{ method: "bottomup", n: 10, mmre: 0, mdmre: 0, pred25: 1 }]);
  });
});
