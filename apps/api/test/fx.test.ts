import { afterEach, describe, expect, it, vi } from "vitest";
import { currentFx, FALLBACK_JPY_PER_USD, refreshFx } from "../src/domain/fx.ts";
import { testEnv } from "./helpers.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

function fakeRates(opts: { frankfurter?: unknown; erApi?: unknown }) {
  const calls: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input instanceof Request ? input.url : input);
    calls.push(url);
    if (url.includes("frankfurter") && opts.frankfurter !== undefined) return Response.json(opts.frankfurter);
    if (url.includes("er-api") && opts.erApi !== undefined) return Response.json(opts.erApi);
    return new Response("down", { status: 503 });
  });
  return calls;
}

describe("exchange rate", () => {
  it("stores the daily rate from Frankfurter", async () => {
    const { env } = testEnv();
    await env.CACHE.delete("fx:usd-jpy");
    fakeRates({ frankfurter: { amount: 1, base: "USD", date: "2026-10-06", rates: { JPY: 158.09 } } });
    expect(await refreshFx(env)).toMatchObject({ jpyPerUsd: 158.09, rateDate: "2026-10-06", source: "frankfurter" });
    vi.restoreAllMocks();
    const calls = fakeRates({});
    expect(await currentFx(env)).toMatchObject({ jpyPerUsd: 158.09 }); // KV から読み、取りに行かない
    expect(calls).toHaveLength(0);
  });

  it("falls back to the second source, then keeps the previous value", async () => {
    const { env } = testEnv();
    await env.CACHE.delete("fx:usd-jpy");
    fakeRates({ erApi: { result: "success", time_last_update_unix: 1_791_331_200, rates: { JPY: 158.145386 } } });
    expect(await refreshFx(env)).toMatchObject({ jpyPerUsd: 158.15, source: "er-api" });
    vi.restoreAllMocks();
    fakeRates({});
    expect(await refreshFx(env)).toBeNull();
    expect((await currentFx(env)).jpyPerUsd).toBe(158.15);
  });

  it("rejects implausible values and uses a clearly marked fallback when nothing is available", async () => {
    const { env } = testEnv();
    await env.CACHE.delete("fx:usd-jpy");
    fakeRates({ frankfurter: { date: "2026-10-06", rates: { JPY: 0.0063 } } });
    expect(await currentFx(env)).toEqual({ jpyPerUsd: FALLBACK_JPY_PER_USD, rateDate: null, fetchedAt: null, source: "fallback" });
  });
});
