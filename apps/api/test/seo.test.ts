import { afterEach, describe, expect, it, vi } from "vitest";
import { call, seedUser, testEnv } from "./helpers.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

// 2026-11-13 の SEO 点検：トップだけを検索エンジンに載せ、ログイン後の画面は noindex のままにする
describe("SEO", () => {
  it("lets search engines index the top page, with description, canonical and OGP", async () => {
    const { env } = testEnv();
    const html = await (await call(env, "/")).text();
    expect(html).not.toContain('name="robots"');
    expect(html).toContain("<title>AI開発、あといくら？残りコストと日数を自動見積もり | DeployCast</title>");
    expect(html).toMatch(/<meta name="description" content="[^"]{60,}"/);
    expect(html).toContain('<link rel="canonical" href="https://deploycast.jp/"');
    expect(html).toContain('<meta property="og:url" content="https://deploycast.jp/"');
    expect(html).toContain('<meta property="og:image" content="https://deploycast.jp/brand/og-image.jpg"');
    expect(html).toContain('<meta name="twitter:card" content="summary_large_image"');
  });

  it("serves the illustrations as AVIF/WebP instead of the heavy PNGs", async () => {
    const { env } = testEnv();
    const html = await (await call(env, "/")).text();
    expect(html).not.toMatch(/\/illustrations\/[^"]+\.png/);
    expect(html).toContain('type="image/avif"');
    expect(html).toContain("/illustrations/worry-estimate-800.webp");
  });

  it("keeps the signed-in pages out of search results", async () => {
    const { env } = testEnv();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("[]", { status: 200 }));
    const user = await seedUser(env);
    const html = await (await call(env, "/settings", { headers: { cookie: user.sessionCookie } })).text();
    expect(html).toContain('<meta name="robots" content="noindex"');
    expect(html).not.toContain('rel="canonical"');
  });
});
