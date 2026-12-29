import { createJobs, type Jobs, receiveWebhook } from "@workspace/core";
import {
  checkoutWebhook,
  createTestCore,
  createTestPayment,
  signWebhook,
  type TestCore,
} from "@workspace/core/testing";
import { webhookEvents } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createDeadHandlers, createHandlers } from "./handlers";

let test: TestCore;
let worker: Jobs;
beforeAll(async () => {
  test = await createTestCore("stripe");
  worker = createJobs({
    databaseUrl: test.url,
    logger: test.core.logger,
    worker: true,
    pollSeconds: 0.5,
  });
  await worker.start();
  await worker.work(createHandlers(test.core), createDeadHandlers(test.core));
});
afterAll(async () => {
  await worker.stop();
  await test.close();
});

const deliver = (body: string) =>
  receiveWebhook(
    test.core,
    "stripe",
    new TextEncoder().encode(body),
    signWebhook(body),
  );
it("marks an event as failed when its job runs out of tries", async () => {
  const { core, fake } = test;
  // The payment has no saved checkout, so every try fails.
  fake.failNext("timeout_before");
  const payment = await createTestPayment(core);
  const body = checkoutWebhook({ ...payment, providerSessionId: "cs_unsaved" });
  await deliver(body);

  const lastTryNow = sql`
    UPDATE pgboss.job SET retry_limit = 0, start_after = now()
     WHERE name = 'webhook.process' AND data->>'payment_id' = ${payment.id}`;
  const readEvent = async () => {
    // Skips the waiting time between tries.
    await core.db.execute(lastTryNow);
    const [event] = await core.db
      .select()
      .from(webhookEvents)
      .where(eq(webhookEvents.dedupeKey, JSON.parse(body).id));
    return event;
  };
  await expect.poll(readEvent, { timeout: 20_000 }).toMatchObject({
    status: "failed",
    error: expect.stringContaining("checkout"),
  });
}, 30_000);
