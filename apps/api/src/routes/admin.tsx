/**
 * 運営者の画面（/admin 以下）：研究データ・AI の利用料・アクセスの記録と、研究データの書き出し。
 * 守りは src/lib/admin.ts の requireAdmin にまとめ、/admin 以下のすべてに付ける。運営者でない人には 404
 */
import type { Context } from "hono";
import { Hono } from "hono";
import type { Child } from "hono/jsx";
import { first } from "../db.ts";
import { MANUAL_GAMMA_DELAY_SECONDS, scheduleForecasts } from "../domain/forecasts.ts";
import { exportView, featuresCsv, loadResearchData } from "../estimate/research-data.ts";
import { listInquiries, setInquiryHandled } from "../domain/inquiries.ts";
import { ADMIN_FP_MEASURE_PATH, ADMIN_INQUIRY_PATH, ADMIN_REAUTH_SECONDS, ADMIN_REFRESH_PATH, recentAudit, requireAdmin } from "../lib/admin.ts";
import { queueFpBackfill } from "../estimate/fp-measure.ts";
import { timingSafeEqual } from "../lib/crypto.ts";
import { nowIso } from "../lib/time.ts";
import type { CurrentUser } from "../lib/web-session.ts";
import { aiSpendReport } from "../llm/budget.ts";
import { AccessPage, AiUsagePage, ResearchPage } from "../views/admin-pages.tsx";
import { InquiriesPage } from "../views/admin-inquiries.tsx";
import { clearPromptTimelineCache, loadPromptTimelines } from "../estimate/prompt-timeline.ts";
import { PromptsPage } from "../views/admin-prompts.tsx";
import { lastProject, page } from "./app.tsx";

type AdminEnv = { Bindings: Env; Variables: { admin: CurrentUser } };

export const admin = new Hono<AdminEnv>();

admin.use("/admin", requireAdmin);
admin.use("/admin/*", requireAdmin);

async function show(c: Context<AdminEnv>, title: string, body: Child) {
  const user = c.get("admin");
  return page(c as unknown as Context<{ Bindings: Env }>, user, { title, section: "admin", project: await lastProject(c as unknown as Context<{ Bindings: Env }>, user), body });
}

admin.get("/admin", (c) => c.redirect("/admin/research"));

admin.get("/admin/research", async (c) => {
  const last = await first<{ at: string | null }>(c.env.DB, "SELECT MAX(updated_at) AS at FROM feature_actuals");
  const fp = c.req.query("fp");
  const refresh = {
    csrf: c.get("admin").csrf,
    lastAt: last?.at ?? null,
    started: c.req.query("refreshed") === "1",
    fpQueued: fp === undefined || !/^\d+$/.test(fp) ? null : Number(fp),
  };
  return show(c, "研究データ", <ResearchPage d={await loadResearchData(c.env, nowIso())} refresh={refresh} />);
});

/** プロジェクトごとの、プロンプトの回数の推移（日ごと・機能ごとの累計） */
admin.get("/admin/prompts", async (c) => show(c, "プロンプトの推移", <PromptsPage timelines={await loadPromptTimelines(c.env)} />));

/** 問い合わせ（要件定義書 §4.6）。対応していないものを上に、新しい順 */
admin.get("/admin/inquiries", async (c) =>
  show(c, "問い合わせ", <InquiriesPage rows={await listInquiries(c.env.DB)} csrf={c.get("admin").csrf} action={ADMIN_INQUIRY_PATH} />),
);

admin.post(ADMIN_INQUIRY_PATH, async (c) => {
  const form = await c.req.parseBody();
  if (!timingSafeEqual(String(form["csrf"] ?? ""), c.get("admin").csrf)) return c.text("forbidden", 403);
  const id = String(form["id"] ?? "");
  if (id !== "") await setInquiryHandled(c.env.DB, id, form["handled"] === "1", nowIso());
  return c.redirect("/admin/inquiries", 303);
});

admin.post(ADMIN_REFRESH_PATH, async (c) => {
  const form = await c.req.parseBody();
  if (!timingSafeEqual(String(form["csrf"] ?? ""), c.get("admin").csrf)) return c.text("forbidden", 403);
  await scheduleForecasts(c.env, nowIso(), MANUAL_GAMMA_DELAY_SECONDS);
  await clearPromptTimelineCache(c.env);
  return c.redirect("/admin/research?refreshed=1", 303);
});

/** これまでのプロジェクトの FP を、IFPUG の手順で数え直す仕事を積む（ADR 0035。まだ今の方式で数えていないプロジェクトだけ） */
admin.post(ADMIN_FP_MEASURE_PATH, async (c) => {
  const form = await c.req.parseBody();
  if (!timingSafeEqual(String(form["csrf"] ?? ""), c.get("admin").csrf)) return c.text("forbidden", 403);
  const queued = await queueFpBackfill(c.env, nowIso());
  return c.redirect(`/admin/research?fp=${queued}`, 303);
});

admin.get("/admin/ai-usage", async (c) => show(c, "AIの利用料", <AiUsagePage r={await aiSpendReport(c.env, nowIso())} />));

admin.get("/admin/access", async (c) => show(c, "アクセスの記録", <AccessPage rows={await recentAudit(c.env.DB)} reauthHours={ADMIN_REAUTH_SECONDS / 3600} />));

admin.get("/admin/research.json", async (c) => {
  const d = await loadResearchData(c.env, nowIso());
  c.header("content-disposition", `attachment; filename="deploycast-research-${d.generatedAt.slice(0, 10)}.json"`);
  // 書き出しでは、リポジトリ名を匿名のプロジェクトIDに置き換える
  return c.json(exportView(d));
});

admin.get("/admin/research.csv", async (c) => {
  const d = await loadResearchData(c.env, nowIso());
  c.header("content-type", "text/csv; charset=utf-8");
  c.header("content-disposition", `attachment; filename="deploycast-features-${d.generatedAt.slice(0, 10)}.csv"`);
  return c.body(featuresCsv(exportView(d).features));
});
