import { afterEach, describe, expect, it, vi } from "vitest";
import { all, first } from "../src/db.ts";
import { FP_MEASURE_CAP_MICRO, measureFp, queueFpBackfill } from "../src/estimate/fp-measure.ts";
import { countByFeature, dataComplexity, eiComplexity, eoEqComplexity, IFPUG_METHOD_VERSION } from "../src/estimate/ifpug.ts";
import { buildWbs, maybeStartWbs } from "../src/estimate/wbs.ts";
import { INSTRUCTIONS, PROMPT_VERSION } from "../src/estimate/prompt.ts";
import { recordingStatus } from "../src/estimate/research-data.ts";
import { decrypt } from "../src/lib/crypto.ts";
import { seedProject, testEnv, testPrivateKeyPem } from "./helpers.ts";

afterEach(() => vi.restoreAllMocks());

const NOW = "2026-11-26T00:00:00.000Z";
const REQ = ["# 要件定義", "## 機能", ...Array.from({ length: 20 }, (_, i) => `- ユーザーは画面${i}で操作できる`), "## 受け入れ条件", "- 動く"].join("\n");

describe("IFPUG complexity tables", () => {
  it("rates data functions by RET and DET", () => {
    expect(dataComplexity(19, 1)).toBe("low");
    expect(dataComplexity(20, 1)).toBe("low");
    expect(dataComplexity(51, 1)).toBe("average");
    expect(dataComplexity(20, 2)).toBe("average");
    expect(dataComplexity(51, 5)).toBe("high");
    expect(dataComplexity(1, 6)).toBe("average");
    expect(dataComplexity(20, 6)).toBe("high");
    expect(dataComplexity(0, 0)).toBe("low"); // 0 は 1 とみなす
  });

  it("rates external inputs by FTR and DET", () => {
    expect(eiComplexity(4, 1)).toBe("low");
    expect(eiComplexity(5, 1)).toBe("low");
    expect(eiComplexity(16, 1)).toBe("average");
    expect(eiComplexity(5, 2)).toBe("average");
    expect(eiComplexity(16, 2)).toBe("high");
    expect(eiComplexity(1, 3)).toBe("average");
  });

  it("rates external outputs and inquiries by FTR and DET", () => {
    expect(eoEqComplexity(5, 1)).toBe("low");
    expect(eoEqComplexity(6, 1)).toBe("low");
    expect(eoEqComplexity(20, 1)).toBe("average");
    expect(eoEqComplexity(6, 3)).toBe("average");
    expect(eoEqComplexity(20, 3)).toBe("high");
    expect(eoEqComplexity(1, 4)).toBe("average");
  });
});

describe("counting FP by feature", () => {
  it("counts each data function once, in the feature it is assigned to, so the features add up to the application", () => {
    const out = {
      data_functions: [
        { name: "会員", type: "ILF" as const, det: 12, ret: 1, feature_id: "f1" }, // low 7
        { name: "決済サービスの取引", type: "EIF" as const, det: 25, ret: 2, feature_id: "f2" }, // average 7
      ],
      transactions: [
        { name: "会員登録", type: "EI" as const, det: 8, ftr: 1, feature_id: "f1" }, // low 3
        { name: "ログイン", type: "EQ" as const, det: 4, ftr: 1, feature_id: "f1" }, // low 3
        { name: "請求書の出力", type: "EO" as const, det: 22, ftr: 2, feature_id: "f2" }, // high 7
        { name: "どこにもない", type: "EQ" as const, det: 3, ftr: 1, feature_id: "nope" },
      ],
      features: [
        { feature_id: "f1", screens: 2, design_level: "standard" as const },
        { feature_id: "f2", screens: 0, design_level: "high" as const },
      ],
    };
    const { features, dropped } = countByFeature(["f1", "f2", "f3"], out);
    const byId = Object.fromEntries(features.map((f) => [f.featureId, f]));
    expect(byId["f1"]).toMatchObject({ ei: 1, eo: 0, eq: 1, ilf: 1, eif: 0, fp: 13 });
    expect(byId["f2"]).toMatchObject({ ei: 0, eo: 1, eq: 0, ilf: 0, eif: 1, fp: 14 });
    expect(byId["f3"]).toMatchObject({ fp: 0, elements: [], screens: null, designLevel: null });
    expect(byId["f1"]).toMatchObject({ screens: 2, designLevel: "standard" });
    expect(byId["f2"]).toMatchObject({ screens: 0, designLevel: "high" });
    expect(dropped).toBe(1);
    expect(features.reduce((a, f) => a + f.fp, 0)).toBe(27);
    expect(byId["f2"]?.elements.find((e) => e.type === "EO")?.complexity).toBe("high");
  });
});

/** GitHub と OpenAI を真似る。OpenAI は、頼まれた出力の形（WBS か FP の数え直しか）で返す答えを変える */
function fakeApis(outputs: { wbs: unknown; ifpug: unknown }) {
  const openai: Record<string, unknown>[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("/access_tokens")) return Response.json({ token: "ghs_x", expires_at: "2099-01-01T00:00:00Z" });
    if (url === "https://api.openai.com/v1/responses") {
      const body = JSON.parse(String(init?.body)) as { text: { format: { name: string } } };
      openai.push(body as unknown as Record<string, unknown>);
      const out = body.text.format.name === "ifpug_fp" ? outputs.ifpug : outputs.wbs;
      return Response.json({ model: "gpt-6.1-sol-20260929", output_text: JSON.stringify(out), usage: { input_tokens: 9000, output_tokens: 800, input_tokens_details: { cached_tokens: 8000 } } });
    }
    if (/\/repos\/[^/]+\/[^/]+$/.test(url)) return Response.json({ default_branch: "main", created_at: "2025-01-01T00:00:00Z", language: "TypeScript" });
    if (url.endsWith("/commits/main")) return Response.json({ sha: "head1", commit: { committer: { date: "2026-11-25T23:00:00Z" } } });
    if (url.includes("/git/trees/")) return Response.json({ tree: [{ path: "docs/requirements.md", size: 5000, type: "blob" }] });
    if (url.includes("/contents/docs/requirements.md")) return new Response(REQ);
    if (url.includes("/compare/")) return Response.json({ files: [] });
    return new Response("not found", { status: 404 });
  });
  return openai;
}

const wbsFeature = (name: string) => ({
  name,
  description: `${name}を作る`,
  domain: "auth",
  fp: { ei: 1, eo: 1, eq: 1, ilf: 1, eif: 0, complexity: "high" },
  story_points: 3,
  bottomup: { minutes: 60, tokens_in: 100_000, tokens_out: 50_000 },
});

async function setup() {
  const { env: base, jobs } = testEnv();
  const env = { ...base, GITHUB_APP_PRIVATE_KEY: await testPrivateKeyPem(), OPENAI_API_KEY: "sk-test", TYPESAFE_API_KEY: "ts-test", ESTIMATES: "on" };
  const project = await seedProject(env);
  return { env, jobs, project };
}

describe("measuring FP again by the IFPUG procedure (ADR 0035)", () => {
  it("queues a measurement after the first feature list, and keeps the earlier FP as it was", async () => {
    const { env, jobs, project } = await setup();
    const openai = fakeApis({
      wbs: { features: [wbsFeature("会員登録機能"), wbsFeature("ログイン機能")] },
      ifpug: { data_functions: [], transactions: [], features: [] },
    });
    await maybeStartWbs(env, project.id, NOW);
    const build = jobs.find((j) => j.type === "wbs_build");
    if (build?.type !== "wbs_build") throw new Error("no build job");
    await buildWbs(env, project.id, build.versionId, NOW);
    const ids = (await all<{ id: string }>(env.DB, "SELECT id FROM wbs_features WHERE project_id = ? ORDER BY ordinal", project.id)).map((r) => r.id);
    const [signup, login] = ids;
    if (signup === undefined || login === undefined) throw new Error("no features");

    // 数え直しの答え：会員のデータは登録機能に1回だけ、ログインは照会1つ
    openai.length = 0;
    vi.restoreAllMocks();
    fakeApis({
      wbs: null,
      ifpug: {
        data_functions: [{ name: "会員", type: "ILF", det: 12, ret: 1, feature_id: signup }],
        transactions: [
          { name: "会員登録", type: "EI", det: 8, ftr: 1, feature_id: signup },
          { name: "ログイン", type: "EQ", det: 4, ftr: 1, feature_id: login },
        ],
        features: [
          { feature_id: signup, screens: 2, design_level: "high" },
          { feature_id: login, screens: 1, design_level: "standard" },
        ],
      },
    });
    const job = jobs.find((j) => j.type === "fp_measure");
    if (job?.type !== "fp_measure") throw new Error("no fp_measure job");
    expect(await first(env.DB, "SELECT trigger, status, method_version FROM fp_measurements WHERE id = ?", job.measurementId)).toEqual({
      trigger: "initial",
      status: "queued",
      method_version: IFPUG_METHOD_VERSION,
    });
    await measureFp(env, job.measurementId, NOW);

    const m = await first<{ status: string; wbs_version_id: string; source_commit_sha: string; model_id: string }>(
      env.DB,
      "SELECT status, wbs_version_id, source_commit_sha, model_id FROM fp_measurements WHERE id = ?",
      job.measurementId,
    );
    expect(m).toEqual({ status: "ok", wbs_version_id: build.versionId, source_commit_sha: "head1", model_id: "gpt-6.1-sol-20260929" });
    const counts = await all<{ feature_id: string; ei: number; eq: number; ilf: number; fp: number; detail_enc: string }>(
      env.DB,
      "SELECT feature_id, ei, eq, ilf, fp, detail_enc FROM feature_fp_counts WHERE measurement_id = ? ORDER BY fp DESC",
      job.measurementId,
    );
    expect(await all(env.DB, "SELECT screens, design_level FROM feature_fp_counts WHERE measurement_id = ? ORDER BY fp DESC", job.measurementId)).toEqual([
      { screens: 2, design_level: "high" },
      { screens: 1, design_level: "standard" },
    ]);
    expect(counts.map(({ detail_enc: _, ...c }) => c)).toEqual([
      { feature_id: signup, ei: 1, eq: 0, ilf: 1, fp: 10 },
      { feature_id: login, ei: 0, eq: 1, ilf: 0, fp: 3 },
    ]);
    // 要素の名前は暗号化して残す
    expect(counts[0]?.detail_enc).not.toContain("会員");
    expect(JSON.parse(await decrypt(env.ENCRYPTION_KEY, counts[0]?.detail_enc ?? ""))).toContainEqual(expect.objectContaining({ name: "会員", type: "ILF", complexity: "low", points: 7 }));

    // これまでの FP（一括方式）は書き換えない
    const old = await all<{ fp_ei: number; fp_complexity: string }>(env.DB, "SELECT fp_ei, fp_complexity FROM wbs_features WHERE project_id = ?", project.id);
    expect(old.every((f) => f.fp_ei === 1 && f.fp_complexity === "high")).toBe(true);
    expect(await first(env.DB, "SELECT COUNT(*) AS n FROM wbs_feature_sizes s JOIN wbs_features f ON f.id = s.feature_id WHERE f.project_id = ?", project.id)).toEqual({ n: 2 });
    // 利用料は fp_measure として残る
    expect(await first(env.DB, "SELECT COUNT(*) AS n FROM llm_usage WHERE project_id = ? AND purpose = 'fp_measure'", project.id)).toEqual({ n: 1 });
  });

  /** 機能に実績（プロンプト）を入れる。数え直しの対象は実績のあるプロジェクトだけ */
  const addActuals = async (env: Env, projectId: string) =>
    env.DB.prepare(
      `INSERT INTO feature_actuals (feature_id, project_id, sessions, active_seconds, tokens_in, tokens_out, cost_micro, base_tokens_in, base_tokens_out, base_known, updated_at, turns)
       SELECT id, project_id, 1, 60, 1000, 100, 10, 1000, 100, 1, ?, 3 FROM wbs_features WHERE project_id = ?`,
    )
      .bind(NOW, projectId)
      .run();

  it("queues the backfill once per project with recorded work, and not again after it is counted", async () => {
    const { env, jobs, project } = await setup();
    fakeApis({ wbs: { features: [wbsFeature("会員登録機能")] }, ifpug: { data_functions: [], transactions: [], features: [] } });
    await maybeStartWbs(env, project.id, NOW);
    const build = jobs.find((j) => j.type === "wbs_build");
    if (build?.type !== "wbs_build") throw new Error("no build job");
    await buildWbs(env, project.id, build.versionId, NOW);
    await addActuals(env, project.id);
    const initial = jobs.find((j) => j.type === "fp_measure");
    if (initial?.type !== "fp_measure") throw new Error("no fp_measure job");

    // 最初の数え直しがまだ積まれている間は、重ねて積まない
    expect(await queueFpBackfill(env, NOW)).toBe(0);
    await measureFp(env, initial.measurementId, NOW);
    // 今の方式で数え終わったプロジェクトは、積まない
    expect(await queueFpBackfill(env, NOW)).toBe(0);

    // 失敗したものしかなければ、積み直す
    await env.DB.prepare("UPDATE fp_measurements SET status = 'failed' WHERE project_id = ?").bind(project.id).run();
    expect(await queueFpBackfill(env, NOW)).toBe(1);
    expect(await queueFpBackfill(env, NOW)).toBe(0);
    expect(await first(env.DB, "SELECT trigger FROM fp_measurements WHERE project_id = ? AND status = 'queued'", project.id)).toEqual({ trigger: "backfill" });
  });

  it("skips projects without recorded work, and stops at the spending cap", async () => {
    const { env, jobs, project } = await setup();
    fakeApis({ wbs: { features: [wbsFeature("会員登録機能")] }, ifpug: { data_functions: [], transactions: [], features: [] } });
    await maybeStartWbs(env, project.id, NOW);
    const build = jobs.find((j) => j.type === "wbs_build");
    if (build?.type !== "wbs_build") throw new Error("no build job");
    await buildWbs(env, project.id, build.versionId, NOW);
    await env.DB.prepare("UPDATE fp_measurements SET status = 'failed' WHERE project_id = ?").bind(project.id).run();
    // 実績がなければ対象にしない
    expect(await queueFpBackfill(env, NOW)).toBe(0);
    await addActuals(env, project.id);

    // これまでの利用料と、1回分の見込みで上限を超えるなら、AI を呼ばずに閉じる
    await env.DB.prepare(
      "INSERT INTO llm_usage (project_id, purpose, model_id, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_micro, batch, created_at) VALUES (?, 'fp_measure', 'm', 1, 1, 0, 0, ?, 0, ?)",
    )
      .bind(project.id, FP_MEASURE_CAP_MICRO - 100_000, NOW)
      .run();
    expect(await queueFpBackfill(env, NOW)).toBe(1);
    const job = jobs.filter((j) => j.type === "fp_measure").at(-1);
    if (job?.type !== "fp_measure") throw new Error("no fp_measure job");
    await measureFp(env, job.measurementId, NOW);
    expect(await first(env.DB, "SELECT COUNT(*) AS n FROM llm_usage WHERE purpose = 'fp_measure' AND project_id = ?", project.id)).toEqual({ n: 1 }); // 足していない（AI を呼んでいない）
    expect(await first(env.DB, "SELECT status, error_kind FROM fp_measurements WHERE id = ?", job.measurementId)).toEqual({ status: "skipped", error_kind: "cap" });
  });

  it("does nothing when estimates are turned off", async () => {
    const { env, project } = await setup();
    const off = { ...env, ESTIMATES: "off" };
    await env.DB.prepare("INSERT INTO fp_measurements (id, project_id, method_version, status, trigger, created_at) VALUES ('m1', ?, ?, 'queued', 'backfill', ?)")
      .bind(project.id, IFPUG_METHOD_VERSION, NOW)
      .run();
    const spy = vi.spyOn(globalThis, "fetch");
    await measureFp(off, "m1", NOW);
    expect(spy).not.toHaveBeenCalled();
    expect(await first(env.DB, "SELECT status, error_kind FROM fp_measurements WHERE id = 'm1'")).toEqual({ status: "skipped", error_kind: "disabled" });
  });
});

describe("uniform data collection (ADR 0036)", () => {
  it("tells features built before recording apart from features whose prompts went elsewhere", () => {
    const start = "2026-10-08T00:00:00Z";
    expect(recordingStatus(5, start, null, 0)).toBe("recorded");
    // 記録が始まる前のコミットしかなく、申告もない：記録なし
    expect(recordingStatus(0, start, "2026-10-07T12:00:00Z", 0)).toBe("unrecorded");
    expect(recordingStatus(null, start, null, 0)).toBe("unrecorded");
    // 記録が始まったあとのコミットか申告がある：割り当て漏れ
    expect(recordingStatus(0, start, "2026-10-09T00:00:00Z", 0)).toBe("unassigned");
    expect(recordingStatus(0, start, null, 2)).toBe("unassigned");
    // まだ何も記録していないリポジトリ
    expect(recordingStatus(0, null, "2026-10-09T00:00:00Z", 1)).toBe("unrecorded");
  });

  it("asks for features no bigger than two screens and five operations, and keeps design rework out of the list", () => {
    expect(PROMPT_VERSION).toBe("2026-11-27.1");
    expect(INSTRUCTIONS).toContain("画面は2枚まで");
    expect(INSTRUCTIONS).toContain("5つまで");
    expect(INSTRUCTIONS).toContain("デザインのやり直しは、機能にしません");
  });
});
