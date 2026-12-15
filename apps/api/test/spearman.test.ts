import { describe, expect, it } from "vitest";
import { spearman } from "../src/estimate/research-data.ts";

describe("spearman", () => {
  it("順位が完全にそろえば 1、逆なら −1（値の大きさではなく順位で見る）", () => {
    expect(spearman([1, 2, 3, 4], [10, 100, 1000, 10000])?.rho).toBeCloseTo(1, 10);
    expect(spearman([1, 2, 3, 4], [9, 5, 2, 1])?.rho).toBeCloseTo(-1, 10);
  });

  it("同じ値は平均順位にする（scipy.stats.spearmanr と同じ値）", () => {
    expect(spearman([1, 2, 3, 4, 5], [5, 6, 7, 8, 7])?.rho).toBeCloseTo(0.8207826816681233, 10);
  });

  it("3件未満や、全部同じ値のときは出さない", () => {
    expect(spearman([1, 2], [1, 2])).toBeNull();
    expect(spearman([1, 2, 3], [4, 4, 4])).toBeNull();
  });

  it("10件以上で 95% 信頼区間を付け、ρ をはさむ", () => {
    const xs = Array.from({ length: 30 }, (_, i) => i);
    const ys = xs.map((x) => x + ((x * 7) % 5) * 3);
    const r = spearman(xs, ys);
    expect(r?.ci).not.toBeNull();
    expect(r?.ci?.[0]).toBeLessThan(r?.rho ?? 0);
    expect(r?.ci?.[1]).toBeGreaterThan(r?.rho ?? 0);
    expect(spearman(xs.slice(0, 9), ys.slice(0, 9))?.ci).toBeNull();
  });
});
