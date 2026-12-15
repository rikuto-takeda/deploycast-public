import { describe, expect, it } from "vitest";
import { featureActuals, summarize, SUPERVISE_CAP_SECONDS } from "../src/estimate/actuals.ts";
import type { AggregateInput } from "../src/domain/aggregate.ts";

const A = "a".repeat(40);
const B = "b".repeat(40);

function input(): AggregateInput {
  return {
    project: { id: "p", fullName: "a/b" },
    now: "2026-10-08T12:00:00.000Z",
    plan: "ready",
    features: [
      { id: "login", ordinal: 1, name: "ログイン機能", estTokensIn: 1, estTokensOut: 1, userState: null, userStateAt: null },
      { id: "signup", ordinal: 2, name: "新規会員登録機能", estTokensIn: 1, estTokensOut: 1, userState: null, userStateAt: null },
    ],
    sessions: [{ id: "s1", startedAt: "2026-10-08T10:00:00.000Z", costMicro: 1_000_000, activeSeconds: 600, failed: false, branch: "main", issueNumber: null, prNumber: null }],
    usage: [],
    sessionCommits: [
      { sessionId: "s1", sha: A },
      { sessionId: "s1", sha: B },
    ],
    commitLinks: [
      { sha: A, featureId: "login", finishing: null, committedAt: null },
      { sha: B, featureId: "signup", finishing: null, committedAt: null },
    ],
    branchLinks: [],
    taskLinks: [],
    issues: [],
    milestones: [],
  };
}

const used = [{ session_id: "s1", model_id: "claude-opus-5-5", tokens_in: 100, tokens_out: 300, tokens_cache_read: 0, tokens_cache_write_5m: 0, tokens_cache_write_1h: 0, cost_microusd: 1_000_000 }];
const at = (min: number, sec = 0) => new Date(Date.parse("2026-10-08T10:00:00.000Z") + min * 60_000 + sec * 1000).toISOString();
const turn = (i: number, start: number, end: number, tokens: number, extra: Record<string, unknown> = {}) => ({
  session_id: "s1",
  turn_index: i,
  started_at: at(start),
  ended_at: at(end),
  requests: 4,
  interrupted: 0,
  tools_not_completed: 0,
  auto_denials: 0,
  tokens_in: 0,
  tokens_out: tokens,
  tokens_cache_read: 0,
  tokens_cache_write: 0,
  prompt_check: "none",
  intent: null,
  ...extra,
});

describe("prompts per feature (turn-level attribution)", () => {
  it("assigns each prompt to the feature of the next commit, and splits the session cost by tokens", () => {
    const turns = [
      turn(0, 0, 2, 300), // → A（ログイン）
      turn(1, 4, 6, 100, { prompt_check: "same_work", intent: "human_fix" }), // → A
      turn(2, 10, 12, 600), // → B（新規会員登録）
      turn(3, 60, 61, 0), // B のあと：セッションの機能（コミットの多い方。同数なので id 順で login）
    ];
    const stats = [
      { session_id: "s1", sha: A, lines_added: 40, lines_deleted: 5, authored_at: at(7) },
      { session_id: "s1", sha: B, lines_added: 10, lines_deleted: 0, authored_at: at(13) },
    ];
    const langs = [
      { session_id: "s1", sha: A, language: "typescript", additions: 35, deletions: 5 },
      { session_id: "s1", sha: A, language: "css", additions: 5, deletions: 0 },
      { session_id: "s1", sha: B, language: "typescript", additions: 10, deletions: 0 },
    ];
    const usage = [{ session_id: "s1", model_id: "claude-opus-5-5", tokens_in: 0, tokens_out: 1000, tokens_cache_read: 0, tokens_cache_write_5m: 0, tokens_cache_write_1h: 0, cost_microusd: 1_000_000 }];
    const byId = new Map(featureActuals(input(), usage, turns, stats, [], undefined, langs).map((a) => [a.featureId, a]));
    const login = byId.get("login");
    const signup = byId.get("signup");

    // プロンプト回数と内訳
    expect(login?.checks.turns).toBe(3);
    // 金額が分かっているセッションのプロンプトの数（1回あたりのコストの分母）
    expect(login?.costTurns).toBe(3);
    expect(login?.checks.turnsHumanFix).toBe(1);
    expect(login?.prompts.turnsNew).toBe(2);
    expect(signup?.checks.turns).toBe(1);
    expect(signup?.prompts.turnsNew).toBe(1);
    // 金額はターンのトークンの割合（login 400 : signup 600）
    expect(login?.costMicro).toBe(400_000);
    expect(signup?.costMicro).toBe(600_000);
    expect(login?.tokensOut).toBe(400);
    expect(signup?.mainModel).toBe("claude-opus-5-5");
    // 1プロンプトあたりのトークン
    expect(login?.prompts.tokensPerPrompt).toMatchObject({ n: 3, median: 100 });
    expect(login?.prompts.tokensPerPrompt?.mean).toBeCloseTo(400 / 3);
    expect(signup?.prompts.requestsPerPrompt).toBe(4);
    // 監督時間：返答の終わりから次のプロンプトまでを、返答したターンの機能に数える。
    // 2分→4分（120秒）と 6分→10分（240秒）は login。12分→60分は30分を超えるので休憩として除く
    expect(login?.prompts.supervise).toEqual({ n: 2, mean: 180, median: 180, sd: 60 });
    expect(signup?.prompts.supervise).toBeNull();
    // 行数と言語
    expect(login?.prompts).toMatchObject({ linesAdded: 40, linesDeleted: 5 });
    expect(login?.prompts.langLines).toEqual([
      { language: "typescript", additions: 35, deletions: 5 },
      { language: "css", additions: 5, deletions: 0 },
    ]);
    expect(signup?.prompts.linesAdded).toBe(10);
  });

  it("falls back to the session's feature when turns have no tokens (old CLI)", () => {
    const old = [turn(0, 0, 2, 0, { tokens_out: null, prompt_check: null })];
    const [login] = featureActuals(input(), used, old, [], []);
    expect(login).toMatchObject({ featureId: "login", sessions: 1, costMicro: 1_000_000, baseKnown: false });
    expect(login?.prompts.turnsNew).toBeNull();
    expect(login?.prompts.tokensPerPrompt).toBeNull();
  });

  it("keeps the base known when only interrupted turns have no tokens", () => {
    const turns = [turn(0, 0, 2, 300), turn(1, 4, 5, 0, { tokens_in: null, tokens_out: null, interrupted: 1 })];
    const [login] = featureActuals(input(), used, turns, [], []);
    expect(login).toMatchObject({ baseKnown: true, baseTokensOut: 300 });
    expect(login?.prompts.tokensPerPrompt?.n).toBe(1);
  });

  it("still marks the base unknown when a turn without tokens was not rejected", () => {
    const turns = [turn(0, 0, 2, 300), turn(1, 4, 5, 0, { tokens_in: null, tokens_out: null })];
    const [login] = featureActuals(input(), used, turns, [], []);
    expect(login?.baseKnown).toBe(false);
  });

  it("treats a turn without tokens as zero when a later turn has tokens (the AI was not called), and keeps splitting by tokens", () => {
    // 0: ログイン 300 → A ／ 1: AI を呼ばなかった（ローカルのコマンドなど） ／ 2: 新規会員登録 100 → B
    const turns = [turn(0, 0, 2, 300), turn(1, 4, 5, 0, { tokens_in: null, tokens_out: null }), turn(2, 6, 8, 100)];
    const stats = [
      { session_id: "s1", sha: A, lines_added: 1, lines_deleted: 0, authored_at: at(3) },
      { session_id: "s1", sha: B, lines_added: 1, lines_deleted: 0, authored_at: at(9) },
    ];
    const usage = [{ ...used[0]!, tokens_in: 0, tokens_out: 400 }];
    const byId = new Map(featureActuals(input(), usage, turns, stats, []).map((a) => [a.featureId, a]));
    // ターンの数（1 : 2）ではなく、トークン（300 : 100）で分ける
    expect(byId.get("login")).toMatchObject({ baseKnown: true, costMicro: 750_000, tokensOut: 300, baseTokensOut: 300 });
    expect(byId.get("signup")).toMatchObject({ baseKnown: true, costMicro: 250_000, tokensOut: 100, baseTokensOut: 100 });
  });

  it("splits first-pass tokens of a turn across features like the total, so they never exceed it", () => {
    // 1つのコミットで、ログイン 3 : 新規会員登録 1 の行数
    const split = { ...input(), sessionCommits: [{ sessionId: "s1", sha: A }], commitLinks: [{ sha: A, featureId: "login", finishing: null, committedAt: null, lines: [{ featureId: "login", lines: 30 }, { featureId: "signup", lines: 10 }] }] };
    const stats = [{ session_id: "s1", sha: A, lines_added: 40, lines_deleted: 0, authored_at: at(3) }];
    const byId = new Map(featureActuals(split, [{ ...used[0]!, tokens_in: 0, tokens_out: 300 }], [turn(0, 0, 2, 300)], stats, []).map((a) => [a.featureId, a]));
    expect(byId.get("login")).toMatchObject({ tokensOut: 225, baseTokensOut: 225 });
    expect(byId.get("signup")).toMatchObject({ tokensOut: 75, baseTokensOut: 75 });
  });

  it("records the paper's ACEM inputs: own input without carried context, rejections and retries, and context growth by position", () => {
    // セッション＝パイプライン。A（ログイン）→ B（新規会員登録）の2区間。B は A の終わりの文脈 1,000 を、問い合わせ2回ぶん持ち越す
    const turns = [
      turn(0, 0, 2, 100, { tokens_in: 500, tokens_cache_read: 0, requests: 1, max_context_tokens: 600 }),
      turn(1, 3, 4, 100, { tokens_in: 100, tokens_cache_read: 300, requests: 1, max_context_tokens: 1000, prompt_check: "same_work", intent: "human_fix" }),
      turn(2, 6, 8, 100, { tokens_in: 400, tokens_cache_read: 2600, requests: 2, max_context_tokens: 1800 }),
      turn(3, 9, 10, 100, { tokens_in: 100, tokens_cache_read: 1900, requests: 1, max_context_tokens: 2000, prompt_check: "same_work", intent: "human_fix" }),
      turn(4, 11, 12, 100, { tokens_in: 100, tokens_cache_read: 1900, requests: 1, max_context_tokens: 2100, prompt_check: "same_work", intent: "human_fix" }),
    ];
    const stats = [
      { session_id: "s1", sha: A, lines_added: 1, lines_deleted: 0, authored_at: at(5) },
      { session_id: "s1", sha: B, lines_added: 1, lines_deleted: 0, authored_at: at(13) },
    ];
    const usage = [{ ...used[0]!, tokens_in: 1200, tokens_cache_read: 6700, tokens_out: 500 }];
    const byId = new Map(featureActuals(input(), usage, turns, stats, []).map((a) => [a.featureId, a]));
    const login = byId.get("login")?.paper;
    const signup = byId.get("signup")?.paper;
    // A：最初の区間なので持ち越しはない。元の入力は1回目の作業（修正でないターン 0）の 500
    expect(login).toMatchObject({ baseIn: 500, rejOutputs: 1, rejEpisodes: 1, rejRetries: 1, cfSegments: 1 });
    // B：ターン2 は 3,000 のうち 1,000 × 2回 を持ち越した → 元の入力 1,000。修正が2ターン続いたので却下1回・再試行2回
    expect(signup).toMatchObject({ baseIn: 1000, rejOutputs: 1, rejEpisodes: 1, rejRetries: 2, cfSegments: 1 });
    // CF：A は x ＝ 1/2・元の入力 B ＝ 900・入力 T ＝ 900。B は x ＝ 2/2・B ＝ 1,000 × 3・T ＝ 7,000（トークンの量で当てる和）
    expect(login).toMatchObject({ cfSxy: 0, cfSx: 450, cfSb: 900 });
    expect(signup).toMatchObject({ cfSxy: 3000 * 4000, cfSxx: 3000 ** 2, cfSx: 3000, cfSb: 3000 });
  });

  it("does not mark the base unknown for a session that was read and used no tokens", () => {
    const noTokens = [turn(0, 0, 2, 0, { tokens_in: null, tokens_out: null })];
    expect(featureActuals(input(), [], noTokens, [], [])[0]?.baseKnown).toBe(true);
    // 読み取れなかったセッション（金額が分からない）は、トークンがあったかもしれないので印を付ける
    const unread = { ...input(), sessions: input().sessions.map((s) => ({ ...s, costMicro: null })) };
    expect(featureActuals(unread, [], noTokens, [], [])[0]?.baseKnown).toBe(false);
  });

  it("does not count prompts of sessions with unknown cost as priced prompts", () => {
    const base = input();
    const unknown = { ...base, sessions: base.sessions.map((s) => ({ ...s, costMicro: null })) };
    const [login] = featureActuals(unknown, [], [turn(0, 0, 2, 0, { tokens_out: null, prompt_check: null })], [], []);
    expect(login).toMatchObject({ costMicro: 0, costTurns: 0 });
    expect(login?.checks.turns).toBe(1);
  });

  it("summarizes with mean, median and population standard deviation", () => {
    expect(summarize([])).toBeNull();
    expect(summarize([2, 4, 4, 4, 5, 5, 7, 9])).toEqual({ n: 8, mean: 5, median: 4.5, sd: 2 });
    expect(SUPERVISE_CAP_SECONDS).toBe(1800);
  });
});

describe("AI running time per feature", () => {
  it("sums each turn's start-to-end minus permission waits, using the last hook for interrupted turns", () => {
    const turns = [
      turn(0, 0, 4, 300, { permission_wait_seconds: 60 }), // → login：4分 − 1分 ＝ 180秒
      turn(1, 5, 6, 100, { ended_at: null, last_event_at: at(5, 30), interrupted: 1 }), // → login：中断。最後の hook まで 30秒
      turn(2, 10, 12, 600, { ended_at: null, last_event_at: null }), // → signup：終わりが分からない
      turn(3, 14, 15, 100, { permission_wait_seconds: null }), // → signup：古い CLI（許可待ちの記録なし）は 0 とみなす。60秒
    ];
    const stats = [
      { session_id: "s1", sha: A, lines_added: 1, lines_deleted: 0, authored_at: at(7) },
      { session_id: "s1", sha: B, lines_added: 1, lines_deleted: 0, authored_at: at(16) },
    ];
    const byId = new Map(featureActuals(input(), [], turns, stats).map((a) => [a.featureId, a]));
    expect(byId.get("login")?.prompts.ai).toEqual({ seconds: 210, permissionWaitSeconds: 60, estimatedTurns: 1, unknownTurns: 0 });
    expect(byId.get("signup")?.prompts.ai).toEqual({ seconds: 60, permissionWaitSeconds: 0, estimatedTurns: 0, unknownTurns: 1 });
  });
});
