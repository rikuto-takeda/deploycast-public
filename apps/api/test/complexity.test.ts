import { describe, expect, it } from "vitest";
import { complexityClass } from "../src/estimate/complexity.ts";
import { computeGammas, MIN_SAMPLE, type SampleFeature } from "../src/estimate/gamma.ts";

describe("complexity classes A/B/C (fixed FP thresholds)", () => {
  it("splits at FP 20 and 40", () => {
    expect([complexityClass(null), complexityClass(0), complexityClass(3), complexityClass(19.9), complexityClass(20), complexityClass(39), complexityClass(40), complexityClass(222)]).toEqual([
      null, null, "A", "A", "B", "B", "C", "C",
    ]);
  });

  it("computes gamma per class as well", () => {
    const f = (fp: number, i: number): SampleFeature => ({ domain: "ui", mainModel: "m", fp, sp: 3, tokensIn: 1000 * fp * (i + 1), tokensOut: 100 * fp, baseTokensIn: 0, baseTokensOut: 0, baseKnown: false });
    const sample = [...Array.from({ length: MIN_SAMPLE }, (_, i) => f(10, i)), f(30, 0), f(50, 0)];
    const keys = computeGammas(sample).filter((g) => g.kind === "simple" && g.unit === "fp").map((g) => g.groupKey);
    expect(keys).toEqual(expect.arrayContaining(["class:A", "class:B", "class:C"]));
  });
});
