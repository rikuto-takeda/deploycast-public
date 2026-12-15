import { describe, expect, it } from "vitest";
import { FAILED_JOBS_PREFIX, handleBatch, MAX_RETRIES } from "../src/queue/consumer.ts";
import type { Job } from "../src/queue/messages.ts";
import { seedUser, testEnv } from "./helpers.ts";

function fakeMessage(body: Job, attempts: number) {
  const calls: { kind: "ack" | "retry"; delaySeconds?: number }[] = [];
  return {
    calls,
    message: {
      id: `m${attempts}`,
      timestamp: new Date(),
      body,
      attempts,
      ack: () => calls.push({ kind: "ack" }),
      retry: (o?: { delaySeconds?: number }) => calls.push({ kind: "retry", ...(o?.delaySeconds === undefined ? {} : { delaySeconds: o.delaySeconds }) }),
    },
  };
}

describe("queue failures", () => {
  it("retries with growing gaps, and keeps a job that failed every try in R2 instead of dropping it", async () => {
    const { env } = testEnv();
    const user = await seedUser(env);
    await env.RAW.put("sessions/broken.json", "{not json");
    const job: Job = { type: "ingest", userId: user.id, apiKeyId: user.apiKeyId, r2Keys: ["sessions/broken.json"], receivedAt: "2026-11-05T00:00:00.000Z" };

    const first = fakeMessage(job, 1);
    await handleBatch({ messages: [first.message] } as unknown as MessageBatch<Job>, env);
    expect(first.calls).toEqual([{ kind: "retry", delaySeconds: 30 }]);

    const fifth = fakeMessage(job, MAX_RETRIES);
    await handleBatch({ messages: [fifth.message] } as unknown as MessageBatch<Job>, env);
    expect(fifth.calls).toEqual([{ kind: "retry", delaySeconds: 480 }]);

    const last = fakeMessage(job, MAX_RETRIES + 1);
    await handleBatch({ messages: [last.message] } as unknown as MessageBatch<Job>, env);
    expect(last.calls).toEqual([{ kind: "ack" }]);
    const kept = await env.RAW.list({ prefix: FAILED_JOBS_PREFIX });
    expect(kept.objects).toHaveLength(1);
    const body = (await (await env.RAW.get(kept.objects[0]?.key ?? ""))?.json()) as { job: Job; attempts: number };
    expect(body).toMatchObject({ job, attempts: MAX_RETRIES + 1 });
  });
});
