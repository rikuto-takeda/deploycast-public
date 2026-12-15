/** 問い合わせ（要件定義書 §4.6）。ログインしている人だけが送れる。届くのは運営者の画面（/admin/inquiries）だけ */
import { Hono } from "hono";
import { pagePathOf, parseInquiry, saveInquiry } from "../domain/inquiries.ts";
import { timingSafeEqual } from "../lib/crypto.ts";
import { nowIso } from "../lib/time.ts";
import { type CurrentUser, currentUser } from "../lib/web-session.ts";
import { ContactPage } from "../views/contact-page.tsx";
import { githubAvatarUrl, type HeaderAccount } from "../views/layout.tsx";

export const contact = new Hono<{ Bindings: Env }>();

const accountOf = (user: CurrentUser): HeaderAccount => ({ login: user.githubLogin, avatarUrl: githubAvatarUrl(user.githubLogin), settingsPath: "/settings", logoutAction: "/logout" });

contact.get("/contact", async (c) => {
  const user = await currentUser(c);
  if (user === null) return c.redirect(`/login?next=${encodeURIComponent("/contact")}`);
  // どの画面から開いたか：同じサイトから来たときだけ、パスを残す
  const page = pagePathOf(c.req.header("referer"), c.req.url);
  return c.html(<ContactPage account={accountOf(user)} csrf={user.csrf} page={page} sent={c.req.query("sent") === "1"} />);
});

contact.post("/contact", async (c) => {
  const user = await currentUser(c);
  if (user === null) return c.redirect("/login");
  const form = await c.req.parseBody();
  if (!timingSafeEqual(String(form["csrf"] ?? ""), user.csrf)) return c.text("forbidden", 403);
  const parsed = parseInquiry(form);
  const values = { category: typeof form["category"] === "string" ? form["category"] : "", body: typeof form["body"] === "string" ? form["body"] : "" };
  const page = typeof form["page"] === "string" ? form["page"] : null;
  if (!parsed.ok) return c.html(<ContactPage account={accountOf(user)} csrf={user.csrf} page={page} values={values} error={parsed.error} />, 400);
  const r = await saveInquiry(c.env.DB, user.id, parsed.value, nowIso());
  if (r === "limit") return c.html(<ContactPage account={accountOf(user)} csrf={user.csrf} page={page} values={values} error="limit" />, 429);
  return c.redirect("/contact?sent=1", 303);
});
