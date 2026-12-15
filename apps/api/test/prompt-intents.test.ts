import { afterEach, describe, expect, it, vi } from "vitest";
import { all, first, run } from "../src/db.ts";
import { call, ingestJob, seedProject, seedUser, snapshot, testEnv } from "./helpers.ts";

afterEach(() => vi.restoreAllMocks());

const SECRET = "ボタンが動かない SECRET-PROMPT-TEXT";

function fakeJev(opts: { status?: number; choice?: string } = {}) {
  const prompts: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url !== "https://api.typesafe.ai/v1/systemone") return new Response("not found", { status: 404 });
    const body = JSON.parse(String(init?.body)) as { state: { prompt: string }; questions: { intent: { criteria: Record<string, string> } } };
    prompts.push(body.state.prompt);
    if (opts.status !== undefined) return new Response("down", { status: opts.status });
    expect(Object.keys(body.questions.intent.criteria)).toEqual(["new", "human_fix", "spec_change", "other"]);
    return Response.json({ model: "jev-1.13.0", answers: { intent: { choice: opts.choice ?? "human_fix", confidence: 0.87 } }, usage: { input_tokens: 120 } });
  });
  return prompts;
}

async function setup(withProject = true) {
  const { env: base } = testEnv();
  const env = { ...base, TYPESAFE_API_KEY: "ts-test", ESTIMATES: "on" };
  const user = await seedUser(env);
  const s = snapshot();
  await ingestJob(env, user, [s]);
  if (withProject) {
    const project = await seedProject(env);
    await run(env.DB, "UPDATE sessions SET project_id = ? WHERE id = ?", project.id, s.sessionId);
  }
  const post = (body: unknown, key = user.apiKey) =>
    call(env, "/v1/prompt-intents", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify(body) });
  const item = (turnIndex: number) => ({ turnIndex, startedAt: "2026-10-07T10:01:00.000Z", trigger: "keyword", text: SECRET });
  return { env, user, sessionId: s.sessionId, post, item };
}

describe("POST /v1/prompt-intents (ADR 0015)", () => {
  it("classifies with Jev and keeps only the label, never the text", async () => {
    const prompts = fakeJev();
    const { env, sessionId, post, item } = await setup();
    const res = await post({ sessionId, items: [item(1), item(2)] });
    expect(res.status).toBe(200);
    expect(prompts).toEqual([SECRET, SECRET]);
    const rows = await all(env.DB, "SELECT turn_index, intent, confidence, trigger, model_id, prompt_version FROM turn_intents WHERE session_id = ? ORDER BY turn_index", sessionId);
    expect(rows).toEqual([
      { turn_index: 1, intent: "human_fix", confidence: 0.87, trigger: "keyword", model_id: "jev-1.13.0", prompt_version: "jev-intent-1" },
      { turn_index: 2, intent: "human_fix", confidence: 0.87, trigger: "keyword", model_id: "jev-1.13.0", prompt_version: "jev-intent-1" },
    ]);
    expect(await all(env.DB, "SELECT purpose, input_tokens FROM llm_usage WHERE purpose = 'intent'")).toHaveLength(2);

    // 文章は D1・R2 のどこにも残らない
    const tables = await all<{ name: string }>(env.DB, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite_%'");
    for (const { name } of tables) expect(JSON.stringify(await all(env.DB, `SELECT * FROM "${name}"`))).not.toContain("SECRET-PROMPT");
    const listed = await env.RAW.list();
    for (const o of listed.objects) expect(await (await env.RAW.get(o.key))?.text()).not.toContain("SECRET-PROMPT");

    // 同じターンは2回分類しない
    await post({ sessionId, items: [item(1)] });
    expect(prompts).toHaveLength(2);
  });

  it("answers 409 until the session is stored, and for someone else's session", async () => {
    fakeJev();
    const { env, sessionId, post, item } = await setup();
    expect((await post({ sessionId: "not-yet", items: [item(0)] })).status).toBe(409);
    const other = await seedUser(env);
    expect((await post({ sessionId, items: [item(0)] }, other.apiKey)).status).toBe(409);
  });

  it("asks the CLI to keep and resend prompts of sessions not yet attached to a repository (they may be attached later)", async () => {
    const prompts = fakeJev();
    const { env, sessionId, post, item } = await setup(false);
    expect((await post({ sessionId, items: [item(0)] })).status).toBe(409);
    expect(prompts).toEqual([]);
    // あとでリポジトリに結びついたら、送り直した分を分類する
    const project = await seedProject(env);
    await run(env.DB, "UPDATE sessions SET project_id = ? WHERE id = ?", project.id, sessionId);
    expect((await post({ sessionId, items: [item(0)] })).status).toBe(200);
    expect(prompts).toEqual([SECRET]);
  });

  it("asks the CLI to resend when the monthly AI budget is used up, instead of dropping the prompts", async () => {
    const prompts = fakeJev();
    const { env, user, sessionId, item } = await setup();
    // このリポジトリの今月の Jev の使用料を、上限（$1）まで使い切ったことにする
    const capped = { ...env, JEV_MONTHLY_CAP_USD_PER_REPO: "1" };
    const { recordLlmUsage } = await import("../src/llm/usage.ts");
    const s = await first<{ project_id: string }>(env.DB, "SELECT project_id FROM sessions WHERE id = ?", sessionId);
    await recordLlmUsage(env.DB, {
      projectId: s?.project_id ?? "",
      purpose: "intent",
      modelId: "jev-1.13.0",
      inputTokens: 1,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costMicro: 1_000_000,
      createdAt: new Date().toISOString(),
    });
    const res = await call(capped, "/v1/prompt-intents", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${user.apiKey}` },
      body: JSON.stringify({ sessionId, items: [item(0)] }),
    });
    expect(res.status).toBe(503);
    expect(prompts).toEqual([]);
  });

  it("asks the CLI to retry when Jev is down, and rejects bad input and keys", async () => {
    fakeJev({ status: 500 });
    const { sessionId, post, item } = await setup();
    expect((await post({ sessionId, items: [item(0)] })).status).toBe(503);
    expect((await post({ sessionId, items: [] })).status).toBe(400);
    expect((await post({ sessionId, items: [{ ...item(0), trigger: "anything" }] })).status).toBe(400);
    expect((await post({ sessionId, items: [item(0)] }, "dc_wrong")).status).toBe(401);
  });
});
