import { describe, expect, it } from "vitest";
import { compareDeadline, daysPerWeek, jstDay, learnPace, projectFinish, remainingWork, type PaceFeature, type WorkDay } from "../src/domain/pace.ts";

// 2026-10-10 は土曜日
const TODAY = "2026-10-10";
const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const dow = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();

/** 直近 n 日のうち、平日だけ作業した記録（1日 hours 時間） */
function weekdaysOnly(n: number, hours: number): WorkDay[] {
  const out: WorkDay[] = [];
  for (let i = n; i >= 1; i--) {
    const d = addDays(TODAY, -i);
    if (dow(d) !== 0 && dow(d) !== 6) out.push({ date: d, activeSeconds: hours * 3600 });
  }
  return out;
}

const feat = (done: boolean, fp: number | null, bottomupMinutes: number | null = null, estHours: number | null = null): PaceFeature => ({ done, fp, bottomupMinutes, estHours });

describe("learning the pace", () => {
  it("uses Japan time for the day boundary", () => {
    expect(jstDay("2026-10-09T15:30:00.000Z")).toBe("2026-10-10");
    expect(jstDay("2026-10-09T14:30:00.000Z")).toBe("2026-10-09");
  });

  it("learns that weekends are off and how long a work day is", () => {
    const p = learnPace(weekdaysOnly(28, 3), TODAY);
    expect(p.learned).toBe(true);
    expect(p.weekdays[0]?.p).toBe(0);
    expect(p.weekdays[6]?.p).toBe(0);
    expect(p.weekdays[1]?.p).toBe(1);
    expect(p.hoursPerWorkday).toBeCloseTo(3);
    expect(p.workedDays).toBe(20);
  });

  it("shows the days a week from the last 8 weeks, not from the start date", () => {
    const p = learnPace([{ date: addDays(TODAY, -300), activeSeconds: 3600 }, ...weekdaysOnly(56, 3)], TODAY);
    expect(Math.round((p.workFrequency ?? 0) * 7)).toBe(1);
    expect(daysPerWeek(p.weekdays)).toBe(5);
  });

  it("assumes 2 hours every day while the record is short", () => {
    const p = learnPace([{ date: addDays(TODAY, -2), activeSeconds: 7200 }, { date: addDays(TODAY, -1), activeSeconds: 3600 }], TODAY);
    expect(p.learned).toBe(false);
    expect(p.hoursPerWorkday).toBe(2);
    expect(p.weekdays.every((w) => w.p === 1)).toBe(true);
  });

  it("moves the finish date over the weekend when weekends are off", () => {
    const p = learnPace(weekdaysOnly(28, 3), TODAY);
    // 土曜日から、平日5日分：月〜金 → 10月16日（金）
    expect(projectFinish(5, p, TODAY)).toEqual({ finishOn: "2026-10-16", calendarDays: 6 });
  });

  it("does not project when no day of the week has work", () => {
    const p = { ...learnPace(weekdaysOnly(28, 3), TODAY), weekdays: Array.from({ length: 7 }, () => ({ p: 0, hours: 3 })) };
    expect(projectFinish(3, p, TODAY)).toBeNull();
  });
});

describe("remaining work", () => {
  const profile = learnPace(weekdaysOnly(28, 3), TODAY);

  it("estimates from feature size while fewer than 3 features are done", () => {
    // プロンプト回数からの見積もり（ADR 0025）：1時間 ＋ 2時間 ＝ 3時間 → 作業日1日3時間なので1作業日
    const w = remainingWork([feat(true, 10, null, 1), feat(false, 10, null, 1), feat(false, 20, null, 2)], profile);
    expect(w).toMatchObject({ basis: "size", openFp: 30, doneFp: 10, fpPerWorkday: null });
    expect(w?.hours).toBeCloseTo(3);
    expect(w?.workDays).toBeCloseTo(1);
  });

  it("falls back to the bottom-up minutes without the prompt estimate", () => {
    // 360分 ＋ 120分 ＋ 分がない機能は平均（240分）→ 720分 ＝ 12時間 ÷ 3時間 ＝ 4作業日
    const w = remainingWork([feat(false, 10, 360), feat(false, null, 120), feat(false, null, null)], profile);
    expect(w?.basis).toBe("bottomup");
    expect(w?.hours).toBeCloseTo(12);
    expect(w?.workDays).toBeCloseTo(4);
  });

  it("gives nothing when neither the prompt estimate nor the minutes are known", () => {
    expect(remainingWork([feat(false, 10)], profile)).toBeNull();
  });

  it("switches to the actual pace once 3 features are done", () => {
    // 完了の FP 40 ÷ 作業日20日 ＝ 1日2 FP。残り 20 FP ÷ 2 ＝ 10作業日
    const w = remainingWork([feat(true, 10), feat(true, 10), feat(true, 20), feat(false, 20)], profile);
    expect(w).toMatchObject({ basis: "pace", fpPerWorkday: 2, workDays: 10 });
  });

  it("goes back to the size estimate when a done feature is reopened", () => {
    const w = remainingWork([feat(true, 10, null, 1), feat(true, 10, null, 1), feat(false, 20, null, 2), feat(false, 20, null, 2)], profile);
    expect(w?.basis).toBe("size");
  });

  it("finishes today when nothing is left", () => {
    const w = remainingWork([feat(true, 10)], profile);
    expect(w?.workDays).toBe(0);
    expect(projectFinish(0, profile, TODAY)).toEqual({ finishOn: TODAY, calendarDays: 0 });
  });
});

describe("deadline", () => {
  it("shows the slack when on track", () => {
    expect(compareDeadline("2026-10-16", 5, "2026-10-31", TODAY)).toEqual({ outlook: "on_track", slackDays: 15, lateDays: null, neededDaysPerWeek: null });
  });

  it("says how many days a week are needed when behind", () => {
    // 残り6作業日、納期まで10日 → 週 4.2日 → 週5日
    expect(compareDeadline("2026-10-25", 6, "2026-10-20", TODAY)).toEqual({ outlook: "behind", slackDays: null, lateDays: 5, neededDaysPerWeek: 5 });
  });

  it("says it cannot be made even working every day", () => {
    expect(compareDeadline("2026-10-30", 12, "2026-10-15", TODAY)).toMatchObject({ outlook: "behind", lateDays: 15, neededDaysPerWeek: null });
    expect(compareDeadline("2026-10-30", 3, "2026-10-01", TODAY)).toMatchObject({ outlook: "behind", neededDaysPerWeek: null });
  });
});
