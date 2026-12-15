/** 共有リンクを開いた人が見る画面（要件定義書 §4.4）。ログインは要らない。読むだけ */
import { Hono } from "hono";
import { computeDashboard } from "../domain/dashboard-data.ts";
import { findShared } from "../domain/share.ts";
import { nowIso } from "../lib/time.ts";
import { Layout } from "../views/layout.tsx";
import { progressCss } from "../views/progress-page.tsx";
import { SharedView, sharedPageCss } from "../views/share-pages.tsx";
import { userFormat } from "./app.tsx";

export const share = new Hono<{ Bindings: Env }>();

share.get("/s/:token", async (c) => {
  // リンクが外に漏れにくいようにする（検索に載せない・リファラで送らない・埋め込ませない・残さない）
  c.header("cache-control", "no-store, private");
  c.header("x-robots-tag", "noindex, nofollow, noarchive");
  c.header("referrer-policy", "no-referrer");
  c.header("x-frame-options", "DENY");
  c.header("content-security-policy", "frame-ancestors 'none'");
  const now = nowIso();
  const shared = await findShared(c.env, c.req.param("token") ?? "", now);
  if (shared === null) return c.notFound();
  const [d, f] = await Promise.all([computeDashboard(c.env.DB, shared.project, now, c.env.ENCRYPTION_KEY), userFormat(c.env, shared.ownerId)]);
  const name = shared.project.full_name.split("/").at(-1) ?? shared.project.full_name;
  return c.html(
    <Layout title={`${name} の進み具合`} css={sharedPageCss + progressCss} wide>
      <SharedView d={d} f={f} fullName={shared.project.full_name} hideCost={shared.hideCost} />
    </Layout>,
  );
});
