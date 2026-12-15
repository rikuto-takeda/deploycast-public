/** 退会と、その取り消し（ADR 0017） */
import { Hono } from "hono";
import { pendingWithdrawal, restore, WITHDRAWAL_GRACE_DAYS, withdraw } from "../domain/withdrawal.ts";
import { timingSafeEqual } from "../lib/crypto.ts";
import { DASHBOARD } from "../lib/paths.ts";
import { nowIso } from "../lib/time.ts";
import { RESTORE_PATH } from "../lib/withdrawal-guard.ts";
import { currentUser, endSession } from "../lib/web-session.ts";
import { RestorePage, WithdrawnPage, WithdrawPage } from "../views/withdrawal-pages.tsx";

export { RESTORE_PATH };

export const account = new Hono<{ Bindings: Env }>();

account.get("/account/withdraw", async (c) => {
  const user = await currentUser(c);
  if (user === null) return c.redirect(`/login?next=${encodeURIComponent("/account/withdraw")}`);
  if ((await pendingWithdrawal(c.env.DB, user.id)) !== null) return c.redirect(RESTORE_PATH);
  const purgeAfter = new Date(Date.now() + WITHDRAWAL_GRACE_DAYS * 86_400_000).toISOString();
  return c.html(<WithdrawPage csrf={user.csrf} purgeAfter={purgeAfter} />);
});

account.post("/account/withdraw", async (c) => {
  const user = await currentUser(c);
  if (user === null) return c.redirect("/login");
  const form = await c.req.parseBody();
  if (!timingSafeEqual(String(form["csrf"] ?? ""), user.csrf)) return c.text("forbidden", 403);
  const w = await withdraw(c.env.DB, user.id, nowIso());
  await endSession(c);
  // ログアウトした後の画面に、取り消せる期限を出すため（日時だけ。本人を特定する情報は入れない）
  return c.redirect(`/account/withdrawn?until=${encodeURIComponent(w.purgeAfter)}`);
});

account.get("/account/withdrawn", (c) => {
  const until = c.req.query("until");
  const valid = until !== undefined && /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(until) && !Number.isNaN(Date.parse(until)) ? until : null;
  return c.html(<WithdrawnPage purgeAfter={valid} />);
});

account.get(RESTORE_PATH, async (c) => {
  const user = await currentUser(c);
  if (user === null) return c.redirect(`/login?next=${encodeURIComponent(RESTORE_PATH)}`);
  const w = await pendingWithdrawal(c.env.DB, user.id);
  if (w === null) return c.redirect(DASHBOARD);
  return c.html(<RestorePage csrf={user.csrf} purgeAfter={w.purgeAfter} />);
});

account.post(RESTORE_PATH, async (c) => {
  const user = await currentUser(c);
  if (user === null) return c.redirect("/login");
  const form = await c.req.parseBody();
  if (!timingSafeEqual(String(form["csrf"] ?? ""), user.csrf)) return c.text("forbidden", 403);
  await restore(c.env.DB, user.id);
  return c.redirect(DASHBOARD);
});
