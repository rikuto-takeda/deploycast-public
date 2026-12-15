import { Hono } from "hono";
import { scheduleAccessChecks } from "./domain/access.ts";
import { scheduleForecasts } from "./domain/forecasts.ts";
import { refreshFx } from "./domain/fx.ts";
import { sendWeeklySummaries } from "./domain/notify.ts";
import { purgeWithdrawn } from "./domain/withdrawal.ts";
import { recostMissingPrices } from "./domain/recost.ts";
import { nowIso } from "./lib/time.ts";
import { withdrawalGuard } from "./lib/withdrawal-guard.ts";
import { handleBatch } from "./queue/consumer.ts";
import type { Job } from "./queue/messages.ts";
import { app as appPages } from "./routes/app.tsx";
import { auth } from "./routes/auth.tsx";
import { cli } from "./routes/cli.tsx";
import { dashboard } from "./routes/dashboard.tsx";
import { ingest } from "./routes/ingest.ts";
import { admin } from "./routes/admin.tsx";
import { share } from "./routes/share.tsx";
import { mcp } from "./routes/mcp.ts";
import { webhooks } from "./routes/webhooks.ts";

const app = new Hono<{ Bindings: Env }>();

app.get("/healthz", (c) => c.json({ ok: true }));
// 退会の手続き中の人は、取り消しの画面より先に進めない（ADR 0017）
app.use("*", withdrawalGuard);
app.route("/", ingest);
app.route("/", webhooks);
app.route("/", admin);
app.route("/", share);
app.route("/", mcp);
app.route("/", cli);
app.route("/", dashboard);
app.route("/", auth);
app.route("/", appPages);

app.onError((err, c) => {
  console.error("unhandled", err.message);
  return c.json({ error: "server_error" }, 500);
});

export default {
  fetch: app.fetch,
  queue: (batch: MessageBatch<Job>, env: Env) => handleBatch(batch, env),
  // 1日1回：単価のなかったセッションの金額を計算し直す。円表示の換算レートを取り直し、プロジェクトごとの予測を記録する。猶予が過ぎた退会者の情報を消す（ADR 0017）。GitHub でリポジトリにアクセスできるかを確かめ直す。月曜日は週次サマリーを送る
  scheduled: async (_controller: ScheduledController, env: Env) => {
    // 単価がなく金額が空のセッションを、今の単価表で計算し直す（その日の予測に入るよう、先に行う）
    try {
      await recostMissingPrices(env.DB);
    } catch (e) {
      console.error("scheduled task failed", e instanceof Error ? e.message : e);
    }
    const results = await Promise.allSettled([refreshFx(env), scheduleForecasts(env, nowIso()), purgeWithdrawn(env.DB, nowIso()), sendWeeklySummaries(env, nowIso()), scheduleAccessChecks(env, nowIso())]);
    for (const r of results) if (r.status === "rejected") console.error("scheduled task failed", r.reason instanceof Error ? r.reason.message : r.reason);
  },
} satisfies ExportedHandler<Env, Job>;
