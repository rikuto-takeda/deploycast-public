import { afterEach, describe, expect, it, vi } from "vitest";
import { buildLinkRequest, linkToFeature, MAX_FEATURES_PER_QUESTION } from "../src/llm/jev.ts";
import { buildCachedRequest, costMicro, renderDocs, runStep, type CachedRequestInput } from "../src/llm/openai.ts";

afterEach(() => vi.restoreAllMocks());

const base: CachedRequestInput = {
  instructions: "あなたは見積もりの担当です。",
  docs: [
    { path: "docs/b.md", text: "B\r\n" },
    { path: "README.md", text: "A" },
  ],
  prompt: "機能の一覧を作ってください。",
  cacheKey: "wbs:p1:v1",
  schema: { name: "wbs", schema: { type: "object" } },
};

type Msg = { role: string; content: { type: string; text: string; prompt_cache_breakpoint?: unknown }[] };

describe("OpenAI request with prompt caching", () => {
  it("renders documents in a fixed order so the cached prefix is identical", () => {
    expect(renderDocs(base.docs)).toBe("=== README.md ===\nA\n\n=== docs/b.md ===\nB\n");
    expect(renderDocs([...base.docs].reverse())).toBe(renderDocs(base.docs));
  });

  it("keeps instructions and documents first, with a breakpoint after the documents", () => {
    const first = buildCachedRequest(base);
    const retry = buildCachedRequest({ ...base, prompt: "前の応答が壊れていました。もう一度出してください。" });
    const in1 = first["input"] as Msg[];
    const in2 = retry["input"] as Msg[];
    // 指示が変わっても、先頭（指示文と文書）は同じなので、やり直しでは文書をキャッシュから読める
    expect(in2[0]).toEqual(in1[0]);
    expect(in1[0]?.content[1]?.prompt_cache_breakpoint).toEqual({ mode: "explicit" });
    expect(in1.map((m) => m.role)).toEqual(["developer", "user"]);
    expect(first["prompt_cache_options"]).toEqual({ mode: "explicit", ttl: "30m" });
    expect(first["prompt_cache_key"]).toBe("wbs:p1:v1");
    // OpenAI の上限（64文字）を超えるキーは切り詰める
    const long = buildCachedRequest({ ...base, cacheKey: `wbs:${"x".repeat(100)}` });
    expect(String(long["prompt_cache_key"]).length).toBe(64);
  });

  it("prices cached reads at 1/20 and cache writes at 1.25x", () => {
    // 10万トークンの文書：1回目は書き込み、2回目は読み込み
    const first = costMicro({ inputTokens: 101_000, cachedTokens: 0, cacheWriteTokens: 100_000, outputTokens: 2_000 });
    const second = costMicro({ inputTokens: 101_000, cachedTokens: 100_000, cacheWriteTokens: 0, outputTokens: 2_000 });
    expect(first).toBe(100_000 * 2.5 + 1_000 * 2 + 2_000 * 10);
    expect(second).toBe(100_000 * 0.1 + 1_000 * 2 + 2_000 * 10);
  });

  it("applies long-context pricing above 272K input tokens", () => {
    expect(costMicro({ inputTokens: 300_000, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 1_000 })).toBe(300_000 * 2 * 2 + 1_000 * 10 * 1.5);
  });

  it("returns usage and cost, and refuses to run without a key", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({
        model: "gpt-6.1-sol-20260929",
        output_text: '{"features":[]}',
        usage: { input_tokens: 5000, output_tokens: 100, input_tokens_details: { cached_tokens: 4096, cache_write_tokens: 0 } },
      }),
    );
    const r = await runStep("sk-test", base);
    expect(r.modelId).toBe("gpt-6.1-sol-20260929");
    expect(r.usage.cachedTokens).toBe(4096);
    expect(r.costMicro).toBe(Math.round(904 * 2 + 4096 * 0.1 + 100 * 10));
    expect(spy).toHaveBeenCalledOnce();
    await expect(runStep("", base)).rejects.toThrow("OPENAI_API_KEY");
  });
});

describe("Jev feature linking", () => {
  const features = [
    { key: "f1", description: "ログイン" },
    { key: "f2", description: "決済" },
  ];

  it("always offers a 'none' option and caps the number of features", () => {
    const req = buildLinkRequest({ title: "t", body: "b" }, features);
    const q = (req["questions"] as { feature: { type: string; criteria: Record<string, string> } }).feature;
    expect(q.type).toBe("choice");
    expect(Object.keys(q.criteria)).toEqual(["f1", "f2", "none"]);
    const many = Array.from({ length: MAX_FEATURES_PER_QUESTION + 1 }, (_, i) => ({ key: `f${i}`, description: "x" }));
    expect(() => buildLinkRequest({ title: "t", body: "b" }, many)).toThrow();
  });

  it("maps 'none' to null and records the actual model version and cost", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ model: "jev-1.13.0", answers: { feature: { type: "choice", choice: "none", confidence: 0.7 } }, usage: { input_tokens: 1000, output_tokens: 5 } }),
    );
    const r = await linkToFeature("ts-test", { title: "t", body: "b" }, features);
    expect(r).toEqual({ modelId: "jev-1.13.0", featureKey: null, confidence: 0.7, finishing: null, taskType: null, domain: null, fileKeys: [], inputTokens: 1000, costMicro: 42 });
  });

  it("asks which feature each changed file is for (ADR 0030 §2)", async () => {
    const req = buildLinkRequest({ message: "m" }, features, true, false, ["src/login.ts", "src/lib/db.ts", "src/pay.ts"]);
    expect(Object.keys(req["questions"] as object)).toEqual(["feature", "finishing", "file_0", "file_1", "file_2"]);
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({
        model: "jev-1.13.0",
        answers: { feature: { choice: "none", confidence: 0.6 }, file_0: { choice: "f1" }, file_1: { choice: "none" }, file_2: { choice: "gone" } },
        usage: { input_tokens: 1000 },
      }),
    );
    const r = await linkToFeature("ts-test", { message: "m" }, features, true, false, ["a", "b", "c", "d"]);
    // 一覧にない答えは null、答えがなければ undefined
    expect(r.fileKeys).toEqual(["f1", null, null, undefined]);
  });
});

describe("feature lines of a commit (ADR 0030 §2)", () => {
  it("counts each file's lines for its feature, and files not asked for the commit's feature", async () => {
    const { featureLinesOf } = await import("../src/estimate/link.ts");
    const f = (filename: string, additions: number, deletions = 0) => ({ filename, additions, deletions });
    expect(featureLinesOf([f("a", 100), f("b", 50, 10), f("c", 30), f("d", 0)], ["f1", "f2", null, undefined], [f("e", 5)], "f2")).toEqual([
      { featureId: "f1", lines: 100, files: 1 },
      { featureId: "f2", lines: 66, files: 3 },
      { featureId: null, lines: 30, files: 1 },
    ]);
  });
});
