import { describe, expect, it } from "vitest";
import { attributeWork } from "../src/domain/attribution.ts";
import { aggregate, costEvents, featureState, type AggregateInput, type FeatureInput, type SessionInput } from "../src/domain/aggregate.ts";

const NOW = "2026-10-08T12:00:00.000Z";
const daysAgo = (n: number) => new Date(Date.parse(NOW) - n * 86_500_000).toISOString();
const $ = (d: number) => Math.round(d * 1_000_000);

// Opus 5.5：出力 $20 / 100万トークン（pricing.ts）。出力50万トークン ＝ $10
const MODEL = "claude-opus-5-5";

function feature(id: string, ordinal: number, estOutTokens: number | null, extra: Partial<FeatureInput> = {}): FeatureInput {
  return { id, ordinal, name: `機能${ordinal}`, estTokensIn: estOutTokens === null ? null : 0, estTokensOut: estOutTokens, userState: null, userStateAt: null, ...extra };
}

function session(id: string, day: number, cost: number | null, extra: Partial<SessionInput> = {}): SessionInput {
  return { id, startedAt: daysAgo(day), costMicro: cost === null ? null : $(cost), activeSeconds: 600, failed: false, branch: null, issueNumber: null, prNumber: null, ...extra };
}

function input(over: Partial<AggregateInput>): AggregateInput {
  return {
    project: { id: "p1", fullName: "me/app" },
    now: NOW,
    plan: "ready",
    features: [],
    sessions: [],
    usage: [],
    sessionCommits: [],
    commitLinks: [],
    branchLinks: [],
    taskLinks: [],
    issues: [],
    milestones: [],
    ...over,
  };
}

const usageFor = (sessions: SessionInput[]) => sessions.map((s) => ({ sessionId: s.id, modelId: MODEL, outputTokens: 1000, costMicro: s.costMicro }));

describe("attributing sessions to features", () => {
  const features = [feature("f1", 1, 1), feature("f2", 2, 1), feature("f3", 3, 1)];
  it("uses the session's commits first, then the branch, then the linked Issue", () => {
    const sessions = [session("s1", 1, 1, { branch: "feat/x" }), session("s2", 1, 1, { branch: "feat/x" }), session("s3", 1, 1, { issueNumber: 7 }), session("s4", 1, 1)];
    const map = attributeWork({
      features,
      sessions,
      sessionCommits: [
        { sessionId: "s1", sha: "a" },
        { sessionId: "s1", sha: "b" },
        { sessionId: "s1", sha: "c" },
      ],
      commitLinks: [
        { sha: "a", featureId: "f2", finishing: null, committedAt: null },
        { sha: "b", featureId: "f2", finishing: null, committedAt: null },
        { sha: "c", featureId: "f1", finishing: null, committedAt: null },
      ],
      branchLinks: [{ branch: "feat/x", featureId: "f1" }],
      taskLinks: [{ kind: "issue", number: 7, featureId: "f3" }],
    }).sessionFeature;
    expect([...map.entries()]).toEqual([
      ["s1", "f2"],
      ["s2", "f1"],
      ["s3", "f3"],
      ["s4", null],
    ]);
  });
});

describe("feature state", () => {
  const f = feature("f1", 1, 1);
  it("is todo without work, doing with work", () => {
    expect(featureState(f, { activity: [], commits: [], issues: [], now: NOW }).state).toBe("todo");
    expect(featureState(f, { activity: [daysAgo(1)], commits: [], issues: [], now: NOW }).state).toBe("doing");
  });

  it("is done when every linked Issue is closed as completed, and reopens on new work", () => {
    const issues = [{ number: 1, state: "closed", stateReason: "completed", closedAt: daysAgo(3) }];
    expect(featureState(f, { activity: [daysAgo(4)], commits: [], issues, now: NOW })).toMatchObject({ state: "done", source: "issue" });
    expect(featureState(f, { activity: [daysAgo(1)], commits: [], issues, now: NOW }).state).toBe("doing");
  });

  it("is done automatically after 7 quiet days when a recent commit looks like finishing", () => {
    const commits = [{ sha: "a", featureId: "f1", finishing: 0.8, committedAt: daysAgo(8) }];
    expect(featureState(f, { activity: [daysAgo(8)], commits, issues: [], now: NOW })).toMatchObject({ state: "done", source: "auto" });
    // 7日たっていない、または仕上げらしくない
    expect(featureState(f, { activity: [daysAgo(3)], commits, issues: [], now: NOW }).state).toBe("doing");
    expect(featureState(f, { activity: [daysAgo(8)], commits: [{ ...commits[0]!, finishing: 0.2 }], issues: [], now: NOW }).state).toBe("doing");
  });

  it("lets the user's correction win", () => {
    expect(featureState({ ...f, userState: "done", userStateAt: daysAgo(1) }, { activity: [], commits: [], issues: [], now: NOW })).toMatchObject({ state: "done", source: "user" });
    const commits = [{ sha: "a", featureId: "f1", finishing: 0.9, committedAt: daysAgo(10) }];
    expect(featureState({ ...f, userState: "doing" }, { activity: [daysAgo(10)], commits, issues: [], now: NOW }).state).toBe("doing");
  });
});

describe("aggregate", () => {
  it("shows only the spent amount when there is no requirements document", () => {
    const sessions = [session("s1", 1, 4)];
    const d = aggregate(input({ plan: "none", sessions, usage: usageFor(sessions) }));
    expect(d.spentMicro).toBe($(4));
    expect(d.remaining.kind).toBe("insufficient");
    expect(d.daysLeft.kind).toBe("insufficient");
    expect(d.tasks).toEqual([]);
    expect(d.unlinked).toEqual({ sessions: 1, costMicro: $(4) });
  });

  it("estimates from the bottom-up totals before any feature is done", () => {
    // 見積もり：f1 出力 50万トークン（$10）、f2 出力 100万トークン（$20）
    const features = [feature("f1", 1, 500_000), feature("f2", 2, 1_000_000)];
    const sessions = [session("s1", 1, 3, { branch: "f1" }), session("s2", 2, 1), session("s3", 3, 1)];
    const d = aggregate(input({ features, sessions, usage: usageFor(sessions), branchLinks: [{ branch: "f1", featureId: "f1" }] }));
    // EV は 0/50/100（ADR 0024）：作業中の f1 の半分 $5。AC $5 → CPI＝1。あといくら ＝ $30 − $5
    expect(d.remaining).toEqual({ kind: "ok", value: { micro: $(25), basis: "actuals" } });
    expect(d.totalAtCompletion).toEqual({ kind: "ok", value: $(30) });
    expect(d.evm).toMatchObject({ bacMicro: $(30), evMicro: $(5), pvMicro: null, baseline: null });
    // ボトムアップの見積もり（分）がないので、あと何日は出せない（ADR 0023）。前の式の値は研究用にだけ残す
    expect(d.daysLeft.kind).toBe("insufficient");
    // 直近14日の利用 $5 → 1日あたり $5/14 → $25 ÷ ($5/14) ＝ 70日
    expect(d.pace?.daysLeftSpend).toBeCloseTo(70, 1);
    expect(d.tasks.map((t) => [t.title, t.state])).toEqual([
      ["機能1", "doing"],
      ["機能2", "todo"],
    ]);
  });

  it("corrects the remaining estimate by how completed features actually went (CPI)", () => {
    // f1 は見積もり $10 で実際は $20（CPI＝0.5）。残りの f2（見積もり $20）は $40 かかる見込み
    const features = [feature("f1", 1, 500_000, { userState: "done", userStateAt: daysAgo(1) }), feature("f2", 2, 1_000_000)];
    const sessions = [session("s1", 2, 20, { branch: "f1" })];
    const d = aggregate(input({ features, sessions, usage: usageFor(sessions), branchLinks: [{ branch: "f1", featureId: "f1" }] }));
    expect(d.remaining).toEqual({ kind: "ok", value: { micro: $(40), basis: "actuals" } });
    expect(d.progress).toEqual({ done: 1, open: 1, excluded: 0 });
  });

  it("counts all spending, including work not linked to any feature, as the actual cost (AC)", () => {
    // f1（見積もり $10）が完了。f1 に結びついた $5 と、一覧にない作業 $15 → AC ＝ $20、CPI ＝ 10 ÷ 20 ＝ 0.5
    const features = [feature("f1", 1, 500_000, { userState: "done", userStateAt: daysAgo(1) }), feature("f2", 2, 1_000_000)];
    const sessions = [session("s1", 2, 5, { branch: "f1" }), session("s2", 2, 15)];
    const d = aggregate(input({ features, sessions, usage: usageFor(sessions), branchLinks: [{ branch: "f1", featureId: "f1" }] }));
    // あといくら ＝ f2 の見積もり $20 ÷ 0.5
    expect(d.remaining).toEqual({ kind: "ok", value: { micro: $(40), basis: "actuals" } });
    expect(d.totalAtCompletion).toEqual({ kind: "ok", value: $(60) });
  });

  it("does not count unreadable costs as zero", () => {
    const sessions = [session("s1", 1, 2), session("s2", 1, null)];
    const d = aggregate(input({ plan: "none", sessions, usage: usageFor(sessions) }));
    expect(d.spentMicro).toBe($(2));
    expect(d.unknownCostSessions).toBe(1);
    expect(d.unreadUsageSessions).toBe(0);
  });

  it("tells apart the sessions whose transcript could not be read", () => {
    const sessions = [session("s1", 1, null), { ...session("s2", 1, null), usageUnread: true }];
    const d = aggregate(input({ plan: "none", sessions, usage: usageFor(sessions) }));
    expect(d.unknownCostSessions).toBe(2);
    expect(d.unreadUsageSessions).toBe(1);
  });

  it("assumes 2 hours every day until the pace can be learned", () => {
    // 機能2つ（各120分）。記録は3日だけなので、毎日2時間の前提：4時間 ÷ 2時間 ＝ 2作業日 ＝ 2日後
    const features = [feature("f1", 1, 500_000, { bottomupMinutes: 120 }), feature("f2", 2, 500_000, { bottomupMinutes: 120 })];
    const sessions = [session("s1", 1, 2), session("s2", 2, 2), session("s3", 3, 2)];
    const d = aggregate(input({ features, sessions, usage: usageFor(sessions) }));
    expect(d.daysLeft).toEqual({
      kind: "ok",
      value: { calendarDays: 2, workDays: 2, finishOn: "2026-10-10", basis: "bottomup", assumedDaily: true },
    });
    expect(d.pace?.learned).toBe(false);
  });

  it("compares the projected finish with the nearest milestone due date", () => {
    const features = [feature("f1", 1, 500_000)];
    const sessions = [session("s1", 1, 5), session("s2", 2, 5), session("s3", 3, 4)];
    const d = aggregate(input({ features, sessions, usage: usageFor(sessions), milestones: [{ number: 1, state: "open", dueOn: daysAgo(-60) }] }));
    // 見積もりがないので日数は出せず、期日との比較も「分からない」
    expect(d.daysLeft.kind).toBe("insufficient");
    expect(d.deadline).toMatchObject({ source: "milestone", outlook: "unknown" });
  });

  it("compares the finish date with the deadline the user entered, before the milestone", () => {
    const features = [feature("f1", 1, 500_000, { bottomupMinutes: 120 })];
    const sessions = [session("s1", 1, 5)];
    const pace = { days: [{ date: "2026-10-07", activeSeconds: 3600 }], rates: { promptsPerFp: null, secondsPerPrompt: null }, deadline: "2026-10-31" };
    const d = aggregate(input({ features, sessions, usage: usageFor(sessions), pace, milestones: [{ number: 1, state: "open", dueOn: daysAgo(-60) }] }));
    // 120分 ÷ 2時間 ＝ 1作業日 → 10月9日。納期の10月31日まで22日の余裕
    expect(d.deadline).toEqual({ dueOn: "2026-10-31", source: "user", outlook: "on_track", slackDays: 22, lateDays: null, neededDaysPerWeek: null });
  });

  it("builds a daily cumulative series ending today", () => {
    const sessions = [session("s1", 3, 2), session("s2", 1, 3)];
    const d = aggregate(input({ plan: "none", sessions, usage: usageFor(sessions) }));
    expect(d.daily.at(-1)?.spentMicro).toBe($(5));
    expect(d.daily[0]?.spentMicro).toBe(0);
  });
});

describe("attributing turns with agent marks (ADR 0019, ADR 0030)", () => {
  const T = (m: number) => `2026-10-15T04:${String(m).padStart(2, "0")}:00.000Z`;
  const features = ["f1", "f2", "f3"].map((id, i) => feature(id, i + 1, 1));

  it("weights by turn count when turn tokens are unknown, and ignores marks for unknown features", () => {
    const work = attributeWork({
      features,
      sessions: [session("s", 1, 1)],
      sessionCommits: [],
      commitLinks: [],
      branchLinks: [],
      taskLinks: [],
      marks: [
        { sessionId: "s", turnIndex: 0, featureId: "f1", kind: "declare", at: T(0) },
        { sessionId: "s", turnIndex: 2, featureId: "f2", kind: "declare", at: T(2) },
        { sessionId: "x", turnIndex: 0, featureId: "gone", kind: "declare", at: T(0) },
      ],
      turns: [0, 1, 2, 3].map((i) => ({ sessionId: "s", turnIndex: i, startedAt: T(i), tokens: i === 3 ? null : 10 })),
    });
    expect(work.sessionShares.get("s")).toEqual([
      ["f1", 0.5],
      ["f2", 0.5],
    ]);
    expect(work.sessionShares.has("x")).toBe(false);
  });

  it("ends a feature at complete_task, ignores completions never declared, and splits a turn by mark times", () => {
    const work = attributeWork({
      features,
      sessions: [session("s", 1, 1)],
      sessionCommits: [
        { sessionId: "s", sha: "c1" },
        { sessionId: "s", sha: "c3" },
      ],
      commitLinks: [
        { sha: "c1", featureId: "f1", finishing: null, committedAt: T(5) },
        { sha: "c3", featureId: "f3", finishing: null, committedAt: T(30) },
      ],
      branchLinks: [],
      taskLinks: [],
      marks: [
        // まとめて完了にしただけ（作業中にしていない）
        { sessionId: "s", turnIndex: 0, featureId: "f1", kind: "complete", at: T(0) },
        { sessionId: "s", turnIndex: 0, featureId: "f2", kind: "complete", at: T(0) },
        // ターン1：3分 f1、1分 f2
        { sessionId: "s", turnIndex: 1, featureId: "f1", kind: "declare", at: T(1) },
        { sessionId: "s", turnIndex: 1, featureId: "f1", kind: "complete", at: T(4) },
        { sessionId: "s", turnIndex: 1, featureId: "f2", kind: "declare", at: T(4) },
        { sessionId: "s", turnIndex: 1, featureId: "f2", kind: "complete", at: T(5) },
      ],
      turns: [
        { sessionId: "s", turnIndex: 0, startedAt: T(0), endedAt: T(1), tokens: 10 },
        { sessionId: "s", turnIndex: 1, startedAt: T(1), endedAt: T(5), tokens: 40 },
        // 完了のあとのターンは、そのあとのコミットの機能
        { sessionId: "s", turnIndex: 2, startedAt: T(20), endedAt: T(25), tokens: 50 },
      ],
    });
    expect(work.turns.get("s\u00000")).toMatchObject({ method: "commit", featureId: "f1" });
    expect(work.turns.get("s\u00001")?.shares).toEqual([
      ["f1", 0.75],
      ["f2", 0.25],
    ]);
    expect(work.turns.get("s\u00002")).toMatchObject({ method: "commit", featureId: "f3" });
    expect(work.sessionShares.get("s")).toEqual([
      ["f1", 0.4],
      ["f2", 0.1],
      ["f3", 0.5],
    ]);
  });
});

describe("turns long after the last commit (ADR 0030 §4)", () => {
  it("does not put turns started 12 hours or more after the session's last commit into the session's feature", () => {
    const at = (h: number) => new Date(Date.parse("2026-10-15T00:00:00.000Z") + h * 3_600_000).toISOString();
    const work = attributeWork({
      features: [feature("f1", 1, 1)],
      sessions: [session("s", 1, 1)],
      sessionCommits: [{ sessionId: "s", sha: "c" }],
      commitLinks: [{ sha: "c", featureId: "f1", finishing: null, committedAt: at(1) }],
      branchLinks: [],
      taskLinks: [],
      turns: [
        { sessionId: "s", turnIndex: 0, startedAt: at(0), tokens: 10 }, // コミットの前
        { sessionId: "s", turnIndex: 1, startedAt: at(12.9), tokens: 10 }, // 同じ日の続き
        { sessionId: "s", turnIndex: 2, startedAt: at(13), tokens: 20 }, // 最後のコミットから12時間
      ],
    });
    expect(work.turns.get("s\u00001")).toMatchObject({ method: "session", featureId: "f1" });
    expect(work.turns.get("s\u00002")).toMatchObject({ method: "none", featureId: null });
    expect(work.sessionShares.get("s")).toEqual([["f1", 0.5]]);
  });
});

describe("splitting a commit across features (ADR 0030 §2)", () => {
  it("splits turns toward a multi-feature commit by lines, spreading shared files over the commit's features", async () => {
    const { commitShares } = await import("../src/domain/attribution.ts");
    const known = new Set(["f1", "f2"]);
    const link = { sha: "c", featureId: "f1", finishing: null, committedAt: "2026-10-15T05:00:00.000Z" };
    expect(commitShares({ ...link, lines: [{ featureId: "f1", lines: 300 }, { featureId: "f2", lines: 100 }, { featureId: null, lines: 600 }] }, known)).toEqual([
      ["f1", 0.75],
      ["f2", 0.25],
    ]);
    // ファイルごとの判定がない・どの機能のファイルもないときは、コミット全体の機能
    expect(commitShares(link, known)).toEqual([["f1", 1]]);
    expect(commitShares({ ...link, featureId: null, lines: [{ featureId: null, lines: 10 }] }, known)).toEqual([]);

    const work = attributeWork({
      features: [feature("f1", 1, 1), feature("f2", 2, 1)],
      sessions: [session("s", 1, 1)],
      sessionCommits: [{ sessionId: "s", sha: "c" }],
      commitLinks: [{ ...link, lines: [{ featureId: "f1", lines: 300 }, { featureId: "f2", lines: 100 }] }],
      branchLinks: [],
      taskLinks: [],
      turns: [{ sessionId: "s", turnIndex: 0, startedAt: "2026-10-15T04:00:00.000Z", tokens: 10 }],
    });
    expect(work.sessionShares.get("s")).toEqual([
      ["f1", 0.75],
      ["f2", 0.25],
    ]);
  });
});

describe("completion candidates", () => {
  it("marks agent completion awaiting push, and finishing commits within 7 days, as candidates", async () => {
    const { featureState } = await import("../src/domain/aggregate.ts");
    const f = { id: "f", ordinal: 1, name: "", estTokensIn: 1, estTokensOut: 1, userState: null, userStateAt: null } as const;
    const base = { issues: [], now: "2026-10-08T00:00:00.000Z" };
    const agent = featureState({ ...f, agentDoneAt: "2026-10-07T00:00:00.000Z" }, { ...base, activity: ["2026-10-06T00:00:00.000Z"], commits: [], pushedAt: null });
    expect(agent).toMatchObject({ state: "doing", source: "agent", candidate: true, since: "2026-10-07T00:00:00.000Z" });
    const commit = { sha: "a", featureId: "f", finishing: 0.9, committedAt: "2026-10-05T00:00:00.000Z" };
    const auto = featureState(f, { ...base, activity: ["2026-10-05T00:00:00.000Z"], commits: [commit] });
    expect(auto).toMatchObject({ state: "doing", source: "auto", candidate: true, since: "2026-10-05T00:00:00.000Z" });
    // 7日たてば自動で完了
    expect(featureState(f, { ...base, now: "2026-10-13T00:00:00.000Z", activity: ["2026-10-05T00:00:00.000Z"], commits: [commit] })).toMatchObject({ state: "done", candidate: false });
    // 完了した Issue のあとに作業が来たら作業中に戻り、戻った時刻はその作業
    const reopened = featureState(f, {
      ...base,
      activity: ["2026-10-01T00:00:00.000Z", "2026-10-06T00:00:00.000Z"],
      commits: [],
      issues: [{ number: 1, state: "closed", stateReason: "completed", closedAt: "2026-10-03T00:00:00.000Z" }],
    });
    expect(reopened).toMatchObject({ state: "doing", candidate: false, since: "2026-10-06T00:00:00.000Z" });
  });
});

describe("EVM (ADR 0024)", () => {
  it("draws PV from the frozen baseline and EV with the 0/50/100 rule", () => {
    // f1（$10）は完了、f2（$20）は作業中、f3（$10）は未着手 → EV ＝ $10 ＋ $10 ＝ $20
    const features = [
      feature("f1", 1, 500_000, { userState: "done", userStateAt: daysAgo(1), fp: 10 }),
      feature("f2", 2, 1_000_000, { fp: 25 }),
      feature("f3", 3, 500_000, { fp: 10 }),
    ];
    const sessions = [session("s1", 3, 4, { branch: "f1" }), session("s2", 1, 6, { branch: "f2" })];
    const baseline = {
      id: 1,
      createdAt: daysAgo(4),
      reason: "initial" as const,
      wbsVersionId: "v1",
      startOn: "2026-10-06",
      finishOn: "2026-10-10",
      finishSource: "forecast" as const,
      deadlineOn: null,
      estimateBasis: null,
      methodVersion: "2026-10-13.2",
      bacAiMicro: $(40),
      bacHumanSeconds: 4 * 3600,
      evAiStartMicro: 0,
      evHumanStartSeconds: 0,
      weekdayP: [1, 1, 1, 1, 1, 1, 1],
      // 固定した機能ごとの予算額。監督の時間は、固定したあとで見積もりが 1.5・3・1.5時間に増えた
      budgets: new Map([
        ["f1", { aiMicro: $(10), humanSeconds: 3600 }],
        ["f2", { aiMicro: $(20), humanSeconds: 2 * 3600 }],
        ["f3", { aiMicro: $(10), humanSeconds: 3600 }],
      ]),
    };
    const d = aggregate(
      input({
        features,
        sessions,
        usage: usageFor(sessions),
        branchLinks: [
          { branch: "f1", featureId: "f1" },
          { branch: "f2", featureId: "f2" },
        ],
        baseline,
        // 監督工数（ADR 0025）：A は3回、B は6回 × 1回30分（仮の値）。1回あたりの AI コストはまだないので、AI の料金は AI の見積もりのまま
        promptRates: {
          prompts: { A: { value: 3, source: "prior", n: 0 }, B: { value: 6, source: "prior", n: 0 }, C: { value: 12, source: "prior", n: 0 } },
          costPerPromptMicro: null,
          costSource: null,
          supervisePerPromptSeconds: 1800,
          superviseSource: "prior",
          aiSecondsPerPrompt: null,
        },
        supervision: [{ date: "2026-10-07", seconds: 600 }, { date: "2026-10-08", seconds: 900 }],
      }),
    );
    // 10月6日 0時（日本時間）から10月10日の終わりまでの5日（120時間）の直線。今（10月8日 21時）は69時間 → $40 × 69/120 ＝ $23
    // 監督工数：今の見積もりは 1.5時間 ＋ 3時間 ＋ 1.5時間 ＝ 6時間だが、EV は固定した予算額（1・2・1時間、計4時間）で数える
    // EV ＝ 1時間 ＋ 2時間 × 50% ＝ 2時間。PV と同じ基準なので比べられる
    expect(d.evm).toMatchObject({ bacMicro: $(40), evMicro: $(20), pvMicro: $(23), bacHumanSeconds: 4 * 3600, evHumanSeconds: 2 * 3600, pvHumanSeconds: 4 * 69 * 30 });
    // 作り直すときに固定する、今の見積もり
    expect(d.evm?.estimate).toMatchObject({ bacMicro: $(40), bacHumanSeconds: 6 * 3600 });
    expect(d.evm?.estimate.features).toContainEqual({ id: "f2", aiMicro: $(20), humanSeconds: 3 * 3600 });
    expect(d.evm?.acHumanSeconds).toBe(1500);
    // 推移の点は UTC の日の終わり。10月6日 23:59（UTC）は日本時間の10月7日
    expect(d.daily.at(-3)?.humanSeconds).toBe(600);
    expect(d.evm?.pvFuture.at(-1)).toEqual({ date: "2026-10-10", pvMicro: $(40), pvHumanSeconds: 4 * 3600 });
    // 基準の日より前の PV は出さない
    expect(d.daily[0]?.pvMicro).toBeNull();
    expect(d.daily.at(-1)?.pvMicro).toBe($(23));
    // 予定の線は、作業を始めた日の 0時（日本時間）の 0 から引く
    expect(d.evm?.pvStart).toEqual({ at: "2026-10-05T15:00:00.000Z", pvMicro: 0, pvHumanSeconds: 0 });
  });
});

describe("actual cost by day (ADR 0024)", () => {
  const s = (id: string, startedAt: string, costMicro: number | null) =>
    ({ id, startedAt, costMicro, activeSeconds: 0, failed: false, branch: null, issueNumber: null, prNumber: null }) as SessionInput;
  it("spreads a long session's cost over the days its prompts were sent", () => {
    const events = costEvents(
      [s("long", "2026-10-08T08:00:00.000Z", 100), s("short", "2026-10-09T00:00:00.000Z", 30), s("none", "2026-10-10T00:00:00.000Z", null)],
      [
        // トークンの比（1：3）で配る
        { sessionId: "long", at: "2026-10-08T08:01:00.000Z", tokens: 1000 },
        { sessionId: "long", at: "2026-10-13T11:00:00.000Z", tokens: 3000 },
      ],
    );
    expect(events).toEqual([
      { at: Date.parse("2026-10-08T08:01:00.000Z"), micro: 25 },
      { at: Date.parse("2026-10-13T11:00:00.000Z"), micro: 75 },
      // プロンプトの記録がなければ、始めた時刻にまとめる
      { at: Date.parse("2026-10-09T00:00:00.000Z"), micro: 30 },
    ]);
  });
  it("splits evenly by prompts when tokens are unknown, keeping the total", () => {
    const events = costEvents([s("x", "2026-10-08T00:00:00.000Z", 100)], [
      { sessionId: "x", at: "2026-10-08T00:00:00.000Z", tokens: null },
      { sessionId: "x", at: "2026-10-09T00:00:00.000Z", tokens: 10 },
      { sessionId: "x", at: "2026-10-10T00:00:00.000Z", tokens: 10 },
    ]);
    expect(events.map((e) => e.micro)).toEqual([33, 33, 34]);
  });
});

describe("joining a project midway (ADR 0024)", () => {
  it("leaves the work finished before DeployCast was installed out of CPI, but keeps it in EV", () => {
    // 3つとも $10。f1 は使い始める前（5日前）に完了、f2 は使い始めてから完了、f3 は未着手。使った金額は $5
    const features = [
      feature("f1", 1, 500_000, { userState: "done", userStateAt: daysAgo(5) }),
      feature("f2", 2, 500_000, { userState: "done", userStateAt: daysAgo(0.5) }),
      feature("f3", 3, 500_000),
    ];
    const sessions = [session("s1", 1, 5, { branch: "f2" })];
    const d = aggregate(input({ features, sessions, usage: usageFor(sessions), branchLinks: [{ branch: "f2", featureId: "f2" }] }));
    expect(d.evm).toMatchObject({ evMicro: $(20), evBeforeMicro: $(10), adoptedAt: daysAgo(1) });
    // CPI ＝（$20 − $10）÷ $5 ＝ 2 → あといくら ＝ $10 ÷ 2 ＝ $5（前に終わっていた分も入れると CPI 4 で $2.50 になってしまう）
    expect(d.remaining).toEqual({ kind: "ok", value: { micro: $(5), basis: "actuals" } });
  });
});
