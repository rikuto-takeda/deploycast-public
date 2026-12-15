import { describe, expect, it } from "vitest";
import { run } from "../src/db.ts";
import { aiSpendReport, withinAiBudget } from "../src/llm/budget.ts";
import { seedProject, testEnv } from "./helpers.ts";

const NOW = "2026-10-13T00:00:00.000Z";

describe("AI budget per provider", () => {
  it("keeps Jev running when OpenAI has used up its cap, and stops each at its own cap", async () => {
    const { env: base } = testEnv();
    const env = { ...base, AI_MONTHLY_CAP_USD_PER_REPO: "5", AI_MONTHLY_CAP_USD_TOTAL: "30", JEV_MONTHLY_CAP_USD_PER_REPO: "2", JEV_MONTHLY_CAP_USD_TOTAL: "20" };
    const p = await seedProject(env);
    const use = (model: string, micro: number) =>
      run(env.DB, "INSERT INTO llm_usage (project_id, purpose, model_id, input_tokens, output_tokens, cost_micro, created_at) VALUES (?, 'x', ?, 1, 1, ?, ?)", p.id, model, micro, NOW);

    // OpenAI が $5 を使い切った：OpenAI は止め、Jev は動かす
    await use("gpt-6.1-sol", 5_000_000);
    expect(await withinAiBudget(env, p.id, NOW, "openai")).toBe(false);
    expect(await withinAiBudget(env, p.id, NOW, "jev")).toBe(true);

    // Jev が $2 を使い切った：Jev も止める
    await use("jev-1.13.0", 2_000_000);
    expect(await withinAiBudget(env, p.id, NOW, "jev")).toBe(false);

    // 運営者の画面：種類ごとの今月の利用と上限
    const r = await aiSpendReport(env, NOW);
    expect(r.providers).toEqual([
      { provider: "openai", calls: 1, totalMicro: 5_000_000, capTotalMicro: 30_000_000, capPerRepoMicro: 5_000_000, maxRepoMicro: 5_000_000 },
      { provider: "jev", calls: 1, totalMicro: 2_000_000, capTotalMicro: 20_000_000, capPerRepoMicro: 2_000_000, maxRepoMicro: 2_000_000 },
    ]);
  });
});
