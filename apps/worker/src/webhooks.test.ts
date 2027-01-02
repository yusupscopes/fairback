import {
  createJobs,
  type Jobs,
  type Payment,
  receiveWebhook,
} from "@workspace/core";
import {
  checkoutWebhook,
  createTestCore,
  createTestPayment,
  signWebhook,
  type TestCore,
} from "@workspace/core/testing";
import { payments, timelineEvents, webhookEvents } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createDeadHandlers, createHandlers } from "./handlers";
import { noAgent, noEmails } from "./testing";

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
  await worker.work(
    createHandlers(test.core, noEmails, noAgent),
    createDeadHandlers(test.core),
  );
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
const statusOf = async (payment: Payment) => {
  const [row] = await test.core.db
    .select()
    .from(payments)
    .where(eq(payments.id, payment.id));
  return row?.status;
};
const allHandled = () =>
  expect
    .poll(
      () =>
        test.core.db.$count(
          webhookEvents,
          eq(webhookEvents.status, "received"),
        ),
      { timeout: 20_000 },
    )
    .toBe(0);

it("T12: webhooks that arrive twice, out of order, or not at all end in the right status", async () => {
  const { core, fake } = test;
  const twice = await createTestPayment(core);
  const outOfOrder = await createTestPayment(core);
  const notAtAll = await createTestPayment(core);
  for (const payment of [twice, outOfOrder, notAtAll]) {
    fake.settle(payment.providerSessionId ?? "", "succeeded");
  }

  const paid = checkoutWebhook(twice);
  await Promise.all([deliver(paid), deliver(paid)]);
  await deliver(
    checkoutWebhook(outOfOrder, "checkout.session.async_payment_succeeded"),
  );
  await deliver(checkoutWebhook(outOfOrder, "checkout.session.completed"));
  await allHandled();
  await deliver(paid);
  expect(await statusOf(twice)).toBe("succeeded");
  expect(await statusOf(outOfOrder)).toBe("succeeded");
  expect(await statusOf(notAtAll)).toBe("pending");

  // Nothing arrives for this one, so reconciliation has to find it.
  await core.db
    .update(payments)
    .set({ createdAt: sql`now() - interval '16 minutes'` })
    .where(eq(payments.id, notAtAll.id));
  await core.db.transaction((tx) => core.jobs.send(tx, "reconcile", {}));
  await expect
    .poll(() => statusOf(notAtAll), { timeout: 20_000 })
    .toBe("succeeded");

  // Each payment succeeded once.
  const events = await core.db
    .select()
    .from(timelineEvents)
    .where(eq(timelineEvents.type, "payment.succeeded"));
  expect(events.map((event) => event.paymentId).sort()).toEqual(
    [twice.id, outOfOrder.id, notAtAll.id].sort(),
  );
}, 60_000);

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

it("reconciles every 5 minutes and cleans up every day", async () => {
  const { rows } = await test.core.db.execute(
    sql`SELECT name, cron FROM pgboss.schedule ORDER BY name`,
  );
  expect(rows).toEqual([
    { name: "cleanup", cron: "0 3 * * *" },
    { name: "reconcile", cron: "*/5 * * * *" },
  ]);
});
