import { describe, expect, it } from "vitest";
import { baselineReason, creditAt, estimateBasis, EVM_METHOD_VERSION, plannedFraction, type Baseline } from "../src/domain/evm.ts";
import type { PromptRates } from "../src/estimate/prompt-model.ts";

const T = Date.parse("2026-10-10T00:00:00Z");

describe("EV credit (0/50/100)", () => {
  it("counts nothing before the start, half while in progress and all once done", () => {
    const f = { startedAt: "2026-10-05T00:00:00Z", doneAt: "2026-10-09T00:00:00Z", state: "done" as const };
    expect(creditAt(f, Date.parse("2026-10-04T00:00:00Z"))).toBe(0);
    expect(creditAt(f, Date.parse("2026-10-06T00:00:00Z"))).toBe(0.5);
    expect(creditAt(f, T)).toBe(1);
    expect(creditAt({ startedAt: null, doneAt: null, state: "todo" }, T)).toBe(0);
  });
});

describe("planned value", () => {
  // 10月10日 0時（日本時間）から、10月19日の終わり（10月20日 0時）までの10日間
  const b = { startOn: "2026-10-10", finishOn: "2026-10-19" };
  const jst = (s: string) => Date.parse(`${s}+09:00`);
  it("is a straight line in time from the start of the day work started to the end of the planned finish day", () => {
    expect(plannedFraction(b, jst("2026-10-09T23:59:59"))).toBeNull();
    expect(plannedFraction(b, jst("2026-10-10T00:00:00"))).toBe(0);
    expect(plannedFraction(b, jst("2026-10-10T12:00:00"))).toBeCloseTo(0.05);
    expect(plannedFraction(b, jst("2026-10-15T00:00:00"))).toBeCloseTo(0.5);
    expect(plannedFraction(b, jst("2026-10-20T00:00:00"))).toBe(1);
    expect(plannedFraction(b, jst("2026-10-30T00:00:00"))).toBe(1);
    // 作業を始めた日に完了予定なら、その日の終わりに BAC
    expect(plannedFraction({ startOn: "2026-10-10", finishOn: "2026-10-10" }, jst("2026-10-10T12:00:00"))).toBeCloseTo(0.5);
  });
});

describe("re-baselining", () => {
  const rates = (cost: PromptRates["costSource"]): PromptRates => ({
    prompts: { A: { value: 3, source: "prior", n: 0 }, B: { value: 6, source: "prior", n: 0 }, C: { value: 12, source: "prior", n: 0 } },
    costPerPromptMicro: cost === null ? null : 890_000,
    costSource: cost,
    supervisePerPromptSeconds: 1800,
    superviseSource: "prior",
    aiSecondsPerPrompt: null,
  });
  const basis = estimateBasis(rates(null));
  const latest = { wbsVersionId: "v1", deadlineOn: null, estimateBasis: basis, methodVersion: EVM_METHOD_VERSION } as Baseline;
  const at = (over: Partial<{ wbsVersionId: string | null; deadlineOn: string | null; estimateBasis: string | null; startOn: string | null }>) => ({
    wbsVersionId: "v1",
    deadlineOn: null,
    estimateBasis: basis,
    ...over,
  });
  it("makes a new plan when the requirements or the deadline change", () => {
    expect(baselineReason(null, at({}))).toBe("initial");
    expect(baselineReason(latest, at({}))).toBeNull();
    expect(baselineReason(latest, at({ wbsVersionId: "v2" }))).toBe("wbs");
    expect(baselineReason(latest, at({ deadlineOn: "2026-12-01" }))).toBe("deadline");
  });
  it("makes a new plan when the estimate switches to actuals, but not when the averages only move", () => {
    // 1回あたりの AI の料金が、AI の見積もりの代わりの値からこのプロジェクトの実績に変わった（合計の桁が変わる）
    expect(baselineReason(latest, at({ estimateBasis: estimateBasis(rates("project")) }))).toBe("estimate");
    const moved = { ...rates(null), supervisePerPromptSeconds: 1500 };
    expect(estimateBasis(moved)).toBe(basis);
    // 記録が一時的に欠けて、実績から AI の見積もりに戻ったときは引き直さない
    expect(baselineReason({ ...latest, estimateBasis: estimateBasis(rates("project")) }, at({ estimateBasis: basis }))).toBeNull();
    // 全体の実績からこのプロジェクトの実績に変わったら、引き直す
    expect(baselineReason({ ...latest, estimateBasis: estimateBasis(rates("all")) }, at({ estimateBasis: estimateBasis(rates("project")) }))).toBe("estimate");
    // 出どころを持たない古い計画は、1度だけ引き直す
    expect(baselineReason({ ...latest, estimateBasis: null }, at({}))).toBe("estimate");
    expect(baselineReason({ ...latest, estimateBasis: null }, at({ estimateBasis: null }))).toBeNull();
    // 作業を始めた日が前にずれたら（前の記録が届いた）、引き直す。後ろにずれても引き直さない
    expect(baselineReason({ ...latest, startOn: "2026-10-13" }, at({ startOn: "2026-10-08" }))).toBe("start");
    expect(baselineReason({ ...latest, startOn: "2026-10-13" }, at({ startOn: "2026-10-13" }))).toBeNull();
    // PV の引き方を変えたら、引き直す
    expect(baselineReason({ ...latest, methodVersion: "2026-10-10.1" }, at({}))).toBe("method");
  });
});
