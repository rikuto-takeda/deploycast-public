import { describe, expect, it } from "vitest";
import { run } from "../src/db.ts";
import { dailySupervision, estimateFeature, PRIOR_PROMPTS, PRIOR_SUPERVISE_SECONDS, promptRates, type PromptRates } from "../src/estimate/prompt-model.ts";
import { seedProject, seedUser, testEnv } from "./helpers.ts";

const PRIOR: PromptRates = {
  prompts: { A: { value: 3, source: "prior", n: 0 }, B: { value: 6, source: "prior", n: 0 }, C: { value: 12, source: "prior", n: 0 } },
  costPerPromptMicro: null,
  costSource: null,
  supervisePerPromptSeconds: 1800,
  superviseSource: "prior",
  aiSecondsPerPrompt: null,
};

describe("estimating a feature by prompt count (ADR 0025)", () => {
  it("multiplies the prompts of its complexity class by the per-prompt cost and supervision", () => {
    // FP 25 は複雑度 B → 6回。1回 $0.50・監督 30分・AI 2分
    const e = estimateFeature(25, { ...PRIOR, costPerPromptMicro: 500_000, aiSecondsPerPrompt: 120 });
    expect(e).toEqual({ cls: "B", prompts: 6, aiMicro: 3_000_000, superviseSeconds: 6 * 1800, workSeconds: 6 * (1800 + 120) });
  });

  it("uses the middle class when the size is unknown, and no AI cost until there is a per-prompt actual", () => {
    expect(estimateFeature(null, PRIOR)).toMatchObject({ cls: "B", prompts: 6, aiMicro: null });
    expect(estimateFeature(45, PRIOR)).toMatchObject({ cls: "C", prompts: 12 });
  });
});

describe("learning the per-prompt values", () => {
  it("starts from the priors and switches to actuals once there is enough data", async () => {
    const { env } = testEnv();
    const project = await seedProject(env);
    await run(env.DB, "INSERT INTO wbs_versions (id, project_id, created_at, docs_count, docs_bytes, open_issues_count, model_id, prompt_version, status) VALUES ('pv1', ?, '2026-10-01', 1, 1, 0, 'm', 'p', 'ok')", project.id);
    const before = await promptRates(env.DB, project.id);
    expect(before.prompts.A).toMatchObject({ value: PRIOR_PROMPTS.A, source: "prior" });
    expect(before.superviseSource === "prior" ? before.supervisePerPromptSeconds : PRIOR_SUPERVISE_SECONDS).toBe(PRIOR_SUPERVISE_SECONDS);

    // 確定した複雑度 A（FP 6）の機能が5件、それぞれ4回・$2・監督 600秒・AI 240秒
    for (let i = 0; i < 5; i++) {
      await run(
        env.DB,
        `INSERT INTO wbs_features (id, wbs_version_id, project_id, ordinal, name_enc, fp_ei, fp_complexity, finalized_at) VALUES (?, 'pv1', ?, ?, 'x', 2, 'low', '2026-10-05')`,
        `pa${i}`,
        project.id,
        i + 1,
      );
      await run(
        env.DB,
        `INSERT INTO feature_actuals (feature_id, project_id, sessions, active_seconds, tokens_in, tokens_out, cost_micro, base_tokens_in, base_tokens_out, base_known, updated_at, turns, supervise_seconds, ai_seconds)
         VALUES (?, ?, 1, 900, 0, 0, 2000000, 0, 0, 1, '2026-10-05', 4, 600, 240)`,
        `pa${i}`,
        project.id,
      );
    }
    const after = await promptRates(env.DB, project.id);
    expect(after.prompts.A).toEqual({ value: 4, source: "actual", n: 5 });
    expect(after.prompts.C.source).toBe("prior");
    // このプロジェクトのプロンプトが20回：1回 $0.50・監督150秒・AI 60秒
    expect(after).toMatchObject({ costPerPromptMicro: 500_000, costSource: "project", supervisePerPromptSeconds: 150, superviseSource: "project", aiSecondsPerPrompt: 60 });

    // 金額が分からないセッションのプロンプトは、1回あたりのコストの分母に入れない
    // 各機能8回のうち4回だけ金額が分かる：$10 ÷ 20回 ＝ 1回 $0.50（全部で割ると $0.25 に下がってしまう）
    await run(env.DB, "UPDATE feature_actuals SET turns = 8, cost_turns = 4 WHERE project_id = ?", project.id);
    expect((await promptRates(env.DB, project.id)).costPerPromptMicro).toBe(500_000);
    // 金額が分かるプロンプトが20回に届かなければ、このプロジェクトの値は使わない
    await run(env.DB, "UPDATE feature_actuals SET cost_turns = 2 WHERE project_id = ?", project.id);
    expect((await promptRates(env.DB, project.id)).costPerPromptMicro).toBeNull();
  });

  it("measures supervision from the end of a reply to the next prompt, leaving out breaks over 30 minutes", async () => {
    const { env } = testEnv();
    const user = await seedUser(env);
    const project = await seedProject(env);
    await run(
      env.DB,
      `INSERT INTO sessions (id, user_id, api_key_id, project_id, tool_name, tool_version, model_id, started_at, files_changed, lines_added, lines_deleted,
         tool_calls, tool_errors, user_turns, usage_status, cost_microusd_equiv, active_seconds, idle_threshold_seconds, failure_count, recorded_at, received_at)
       VALUES ('sup1', ?, ?, ?, 'claude-code', '1', 'claude-opus-5-5', '2026-10-07T01:00:00.000Z', 0, 0, 0, 0, 0, 3, 'ok', 0, 0, 300, 0, '2026-10-07', '2026-10-07')`,
      user.id,
      user.apiKeyId,
      project.id,
    );
    // 返答の終わり → 次のプロンプト：5分、45分（休憩として除く）
    for (const [i, start, end] of [
      [0, "2026-10-07T01:00:00.000Z", "2026-10-07T01:02:00.000Z"],
      [1, "2026-10-07T01:07:00.000Z", "2026-10-07T01:10:00.000Z"],
      [2, "2026-10-07T01:55:00.000Z", "2026-10-07T01:56:00.000Z"],
    ] as const) {
      await run(env.DB, "INSERT INTO session_turns (session_id, turn_index, started_at, ended_at) VALUES ('sup1', ?, ?, ?)", i, start, end);
    }
    expect(await dailySupervision(env.DB, project.id)).toEqual([{ date: "2026-10-07", seconds: 300 }]);
  });
});
