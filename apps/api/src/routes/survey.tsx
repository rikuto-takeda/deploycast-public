/**
 * 登録時のページ（ADR 0016）。GitHub でログインした後、リポジトリの選択・ダッシュボードの前に出す。
 * アンケートと、利用規約への同意。どちらも必須（ADR 0016）。
 * next：終わった後の行き先。サイト内のパス（リポジトリを選ぶページ・CLI の承認など）はそこ、それ以外はダッシュボード。
 * 古いリンクの install は、リポジトリを選ぶページとして扱う
 */
import { Hono } from "hono";
import { acceptedTerms, acceptTerms, hasAnswered, latestSurvey, parseSurvey, saveSurvey } from "../domain/survey.ts";
import { timingSafeEqual } from "../lib/crypto.ts";
import { CHOOSE_REPOS, DASHBOARD } from "../lib/paths.ts";
import { nowIso } from "../lib/time.ts";
import { currentUser } from "../lib/web-session.ts";
import { SurveyPage } from "../views/survey-page.tsx";
import { TERMS_VERSION, TermsPage } from "../views/terms.tsx";

export function welcomePath(next: string): string {
  return `/welcome?next=${encodeURIComponent(next)}`;
}

/** 行き先として受け付けるのは、サイト内のパスだけ */
function nextOf(v: unknown): string {
  if (v === "install") return CHOOSE_REPOS;
  return typeof v === "string" && v.startsWith("/") && !v.startsWith("//") ? v : DASHBOARD;
}

export const survey = new Hono<{ Bindings: Env }>();

survey.get("/terms", (c) => c.html(<TermsPage />));

survey.get("/welcome", async (c) => {
  const user = await currentUser(c);
  if (user === null) return c.redirect(`/login?next=${encodeURIComponent("/welcome")}`);
  const next = nextOf(c.req.query("next"));
  // 答えていて、規約にも同意していれば出さない
  const showSurvey = !(await hasAnswered(c.env.DB, user.id));
  const needTerms = !(await acceptedTerms(c.env.DB, user.id));
  if (!showSurvey && !needTerms) return c.redirect(next);
  // 質問を足したときの聞き直しでは、前の答えを入れておく
  const prev = showSurvey ? await latestSurvey(c.env.DB, user.id) : null;
  return c.html(<SurveyPage csrf={user.csrf} next={next} showSurvey={showSurvey} needTerms={needTerms} values={prev?.values} />);
});

survey.post("/welcome", async (c) => {
  const user = await currentUser(c);
  if (user === null) return c.redirect("/login");
  const form = await c.req.parseBody();
  if (!timingSafeEqual(String(form["csrf"] ?? ""), user.csrf)) return c.text("forbidden", 403);
  const next = nextOf(form["next"]);
  const showSurvey = !(await hasAnswered(c.env.DB, user.id));
  const needTerms = !(await acceptedTerms(c.env.DB, user.id));
  const values: Record<string, string> = Object.fromEntries(Object.entries(form).flatMap(([k, v]) => (typeof v === "string" ? [[k, v]] : [])));
  const again = (error: "answers" | "terms") =>
    c.html(<SurveyPage csrf={user.csrf} next={next} showSurvey={showSurvey} needTerms={needTerms} values={values} error={error} />, 400);

  // 先にすべて確かめてから保存する（片方だけ保存されないように）
  if (needTerms && form["terms"] !== "agree") return again("terms");
  const answers = showSurvey ? parseSurvey(form) : null;
  if (showSurvey && answers === null) return again("answers");

  const now = nowIso();
  if (needTerms) await acceptTerms(c.env.DB, user.id, TERMS_VERSION, now);
  if (answers !== null) await saveSurvey(c.env.DB, user.id, answers, now);
  return c.redirect(next);
});
