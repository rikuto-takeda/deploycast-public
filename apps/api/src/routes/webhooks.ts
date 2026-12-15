/**
 * GitHub Webhook。署名を検証し、必要な値だけを取り出してキューに入れ、すぐ 200 を返す（GitHub の再送を避ける）。
 * 元のペイロード（タイトル・本文・コミットメッセージを含む）はどこにも保存しない。
 */
import { Hono } from "hono";
import { extractEvent } from "../github/extract.ts";
import { verifyGitHubSignature } from "../lib/crypto.ts";
import type { Job } from "../queue/messages.ts";

export const webhooks = new Hono<{ Bindings: Env }>();

webhooks.post("/webhooks/github", async (c) => {
  const body = await c.req.text();
  if (!(await verifyGitHubSignature(c.env.GITHUB_WEBHOOK_SECRET, body, c.req.header("x-hub-signature-256") ?? null))) {
    return c.json({ error: "invalid_signature" }, 401);
  }
  const eventName = c.req.header("x-github-event") ?? "";
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    return c.json({ error: "invalid_json" }, 400);
  }
  const event = extractEvent(eventName, payload);
  if (event === null) return c.json({ ignored: eventName }, 200);

  const job: Job = { type: "github", deliveryId: c.req.header("x-github-delivery") ?? "", event };
  await c.env.JOBS.send(job);
  return c.json({ queued: event.type }, 200);
});
