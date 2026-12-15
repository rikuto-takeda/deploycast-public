import { describe, expect, it } from "vitest";
import { run } from "../src/db.ts";
import { aggregate, type AggregateInput } from "../src/domain/aggregate.ts";
import { loadAggregateInput } from "../src/domain/dashboard-data.ts";
import { combinePaces, learnPace, type WorkDay } from "../src/domain/pace.ts";
import { grantAccess, ingestJob, seedProject, seedUser, snapshot, testEnv } from "./helpers.ts";

// 2026-10-10 は土曜日
const TODAY = "2026-10-10";
const NOW = "2026-10-10T03:00:00.000Z";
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

/** 直近 n 日のうち、土日だけ作業した記録 */
function weekendsOnly(n: number, hours: number): WorkDay[] {
  const out: WorkDay[] = [];
  for (let i = n; i >= 1; i--) {
    const d = addDays(TODAY, -i);
    if (dow(d) === 0 || dow(d) === 6) out.push({ date: d, activeSeconds: hours * 3600 });
  }
  return out;
}

describe("combining account paces (ADR 0027)", () => {
  it("works on a day if anyone works, and expects everyone's hours on that day", () => {
    const weekday = learnPace(weekdaysOnly(28, 3), TODAY);
    const weekend = learnPace(weekendsOnly(28, 5), TODAY);
    const both = combinePaces([weekday, weekend]);
    expect(both?.learned).toBe(true);
    // 月曜は平日の人だけ、日曜は土日の人だけが作業する
    expect(both?.weekdays[1]?.p).toBeCloseTo(1);
    expect(both?.weekdays[1]?.hours).toBeCloseTo(3);
    expect(both?.weekdays[0]?.p).toBeCloseTo(1);
    expect(both?.weekdays[0]?.hours).toBeCloseTo(5);
    // 2人とも同じ日に作業するなら、その日の時間は足し合わせる
    const twin = combinePaces([weekday, learnPace(weekdaysOnly(28, 2), TODAY)]);
    expect(twin?.weekdays[1]?.hours).toBeCloseTo(5);
  });

  it("ignores people whose pace is not learned yet", () => {
    const fresh = learnPace([{ date: addDays(TODAY, -1), activeSeconds: 3600 }], TODAY);
    expect(fresh.learned).toBe(false);
    expect(combinePaces([fresh])).toBeNull();
    expect(combinePaces([fresh, learnPace(weekdaysOnly(28, 3), TODAY)])?.hoursPerWorkday).toBeCloseTo(3);
  });
});

const baseInput = (over: Partial<AggregateInput>): AggregateInput => ({
  project: { id: "p1", fullName: "me/new-app" },
  now: NOW,
  plan: "ready",
  features: [{ id: "f1", ordinal: 1, name: "機能1", estTokensIn: 0, estTokensOut: 1000, userState: null, userStateAt: null, bottomupMinutes: 600 }],
  sessions: [],
  usage: [],
  sessionCommits: [],
  commitLinks: [],
  branchLinks: [],
  taskLinks: [],
  issues: [],
  milestones: [],
  ...over,
});

describe("choosing the pace for a repository (ADR 0027)", () => {
  it("uses the repository's own record when it is enough", () => {
    const d = aggregate(baseInput({ pace: { days: weekdaysOnly(28, 4), deadline: null, accountDays: [weekendsOnly(28, 1)] } }));
    expect(d.pace?.source).toBe("project");
    expect(d.pace?.hoursPerWorkday).toBeCloseTo(4);
  });

  it("uses the paces people learned in their other repositories for a new one", () => {
    const d = aggregate(baseInput({ pace: { days: [{ date: addDays(TODAY, -1), activeSeconds: 1800 }], deadline: null, accountDays: [weekdaysOnly(28, 3)] } }));
    expect(d.pace?.source).toBe("accounts");
    expect(d.pace?.learned).toBe(true);
    expect(d.pace?.hoursPerWorkday).toBeCloseTo(3);
    expect(d.daysLeft.kind === "ok" && d.daysLeft.value.assumedDaily).toBe(false);
  });

  it("falls back to 2 hours a day when nobody's pace is known", () => {
    const d = aggregate(baseInput({ pace: { days: [], deadline: null, accountDays: [] } }));
    expect(d.pace?.source).toBe("assumed");
    expect(d.pace?.hoursPerWorkday).toBe(2);
  });
});

describe("loading account work days", () => {
  it("collects a contributor's days from all their repositories when the new one has too little", async () => {
    const { env } = testEnv();
    const user = await seedUser(env);
    const oldRepo = await seedProject(env);
    const newRepo = await seedProject(env);
    const oldHmac = await grantAccess(env, user, oldRepo);
    const newHmac = await grantAccess(env, user, newRepo);
    // 前のリポジトリで、4週間の平日に作業した
    const days = weekdaysOnly(28, 3).map((d) => d.date);
    await ingestJob(
      env,
      user,
      days.map((date) => {
        const at = `${date}T01:00:00.000Z`;
        return snapshot({ repoHmac: oldHmac, startedAt: at, endedAt: `${date}T04:00:00.000Z`, recordedAt: `${date}T04:00:00.000Z`, turns: [{ index: 0, startedAt: at, endedAt: `${date}T04:00:00.000Z` }] });
      }),
    );
    // 新しいリポジトリは、昨日1回だけ
    const y = `${addDays(TODAY, -1)}T01:00:00.000Z`;
    await ingestJob(env, user, [snapshot({ repoHmac: newHmac, startedAt: y, endedAt: y, recordedAt: y, turns: [{ index: 0, startedAt: y, endedAt: y }] })]);
    await run(env.DB, "UPDATE sessions SET active_seconds = 10800 WHERE user_id = ?", user.id);

    const fresh = await loadAggregateInput(env.DB, { id: newRepo.id, full_name: newRepo.fullName, installation_id: 1 }, NOW);
    expect(fresh.pace?.accountDays).toHaveLength(1);
    expect(learnPace(fresh.pace?.accountDays?.[0] ?? [], TODAY).learned).toBe(true);
    // 前のリポジトリは自分の記録で学べるので、アカウントの記録は問い合わせない
    const old = await loadAggregateInput(env.DB, { id: oldRepo.id, full_name: oldRepo.fullName, installation_id: 1 }, NOW);
    expect(old.pace?.accountDays).toEqual([]);
  });
});
