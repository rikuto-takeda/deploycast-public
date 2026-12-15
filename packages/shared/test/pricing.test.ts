import { describe, expect, it } from "vitest";
import { costMicroUsd, findPrice, normalizeModelId } from "../src/pricing.ts";

const at = new Date("2026-10-07T00:00:00Z");
const zero = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0 };

describe("normalizeModelId", () => {
  it("drops the date suffix", () => {
    expect(normalizeModelId("claude-haiku-4-5-20251001")).toBe("claude-haiku-4-5");
    expect(normalizeModelId("claude-opus-5-5")).toBe("claude-opus-5-5");
  });
});

describe("costMicroUsd", () => {
  it("prices 1M input + 1M output on Opus 5.5 at $4 + $20", () => {
    const cost = costMicroUsd({ ...zero, inputTokens: 1_000_000, outputTokens: 1_000_000 }, "claude-opus-5-5", at);
    expect(cost).toBe(24_000_000);
  });

  it("prices cache writes by TTL separately", () => {
    const cost = costMicroUsd(
      { ...zero, cacheWrite5mTokens: 1_000_000, cacheWrite1hTokens: 1_000_000, cacheReadTokens: 1_000_000 },
      "claude-sonnet-5-5",
      at,
    );
    // Sonnet 5.5 のキャッシュの読み込みは入力の 0.05 倍（$0.10）
    expect(cost).toBe(2_500_000 + 4_000_000 + 100_000);
  });

  it("handles sub-cent prices without losing precision", () => {
    // Fable 5.1 のキャッシュ読み取りは $0.25/MTok → 1トークン 0.25 マイクロドル
    expect(costMicroUsd({ ...zero, cacheReadTokens: 4 }, "claude-fable-5-1", at)).toBe(1);
  });

  it("uses the fast tier when requested", () => {
    const cost = costMicroUsd({ ...zero, outputTokens: 1_000_000 }, "claude-opus-5-5", at, { tier: "fast" });
    expect(cost).toBe(40_000_000);
  });

  it("applies the 1.1x multiplier for US-only inference", () => {
    const cost = costMicroUsd({ ...zero, inputTokens: 1_000_000 }, "claude-haiku-4-5", at, { inferenceGeo: "us" });
    expect(cost).toBe(1_100_000);
  });

  it("returns null instead of 0 for an unknown model", () => {
    expect(costMicroUsd({ ...zero, inputTokens: 100 }, "claude-unknown-9", at)).toBeNull();
  });

  it("returns null for dates before the first price entry", () => {
    expect(findPrice("claude-opus-5-5", new Date("2026-01-01T00:00:00Z"))).toBeNull();
  });

  it("picks the latest entry effective at the session date", () => {
    const table = [
      { ...findPrice("claude-opus-5-5", at)!, effectiveFrom: "2026-10-06", inputPerMtok: 4_000_000 },
      { ...findPrice("claude-opus-5-5", at)!, effectiveFrom: "2026-12-01", inputPerMtok: 3_000_000 },
    ];
    expect(costMicroUsd({ ...zero, inputTokens: 1_000_000 }, "claude-opus-5-5", at, { table })).toBe(4_000_000);
    expect(
      costMicroUsd({ ...zero, inputTokens: 1_000_000 }, "claude-opus-5-5", new Date("2026-12-02T00:00:00Z"), { table }),
    ).toBe(3_000_000);
  });

  it("stays exact for very large token counts", () => {
    const cost = costMicroUsd({ ...zero, outputTokens: 1_000_000_000 }, "claude-fable-5-1", at);
    expect(cost).toBe(50_000_000_000);
  });
});
