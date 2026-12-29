import { payments, timelineEvents, webhookEvents } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { ensureSession, type Payment } from "./payments";
import { ProviderUnclearError } from "./providers";
import {
  checkoutWebhook,
  createTestCore,
  createTestPayment,
  signWebhook,
  type TestCore,
} from "./testing";
import {
  markWebhookFailed,
  processWebhook,
  receiveWebhook,
  type WebhookJob,
} from "./webhooks";

let test: TestCore;
beforeAll(async () => {
  test = await createTestCore("stripe");
});
afterAll(() => test.close());
beforeEach(() => {
  test.logs.length = 0;
});

/** Receives a webhook and returns the data of its job. */
async function receive(payment: Payment, type?: string): Promise<WebhookJob> {
  const body = checkoutWebhook(payment, type);
  await receiveWebhook(
    test.core,
    "stripe",
    new TextEncoder().encode(body),
    signWebhook(body),
  );
  const { rows } = await test.core.db.execute<{ data: WebhookJob }>(sql`
    SELECT data FROM pgboss.job WHERE name = 'webhook.process'
     ORDER BY (data->>'webhook_event_id')::int DESC LIMIT 1`);
  if (!rows[0]) throw new Error("No job was queued");
  return rows[0].data;
}
const deliver = async (payment: Payment, type?: string) =>
  processWebhook(test.core, await receive(payment, type));

const settle = (payment: Payment, status: "succeeded" | "failed" | "expired") =>
  test.fake.settle(payment.providerSessionId ?? "", status);
const read = async (id: string) => {
  const [row] = await test.core.db
    .select()
    .from(payments)
    .where(eq(payments.id, id));
  return row;
};
const readEvent = async (id: number) => {
  const [row] = await test.core.db
    .select()
    .from(webhookEvents)
    .where(eq(webhookEvents.id, id));
  return row;
};
const timeline = async (id: string) => {
  const rows = await test.core.db
    .select()
    .from(timelineEvents)
    .where(eq(timelineEvents.paymentId, id))
    .orderBy(timelineEvents.id);
  return rows.map((row) => `${row.type} by ${row.actor}`);
};
const loggedErrors = () =>
  test.logs.map((line) => JSON.parse(line)).filter((line) => line.level === 50);

it("T5: a paid webhook moves the payment to succeeded and adds a timeline event", async () => {
  const payment = await createTestPayment(test.core);
  settle(payment, "succeeded");
  const job = await receive(payment);
  await processWebhook(test.core, job);

  expect(await read(payment.id)).toMatchObject({
    status: "succeeded",
    providerPaymentId: expect.stringMatching(/^pi_/),
    succeededAt: expect.any(Date),
  });
  expect(await timeline(payment.id)).toEqual([
    "payment.created by api",
    "payment.pending by api",
    "payment.succeeded by webhook",
  ]);
  expect(await readEvent(job.webhook_event_id)).toMatchObject({
    status: "processed",
    tries: 1,
    lastTryAt: expect.any(Date),
    processedAt: expect.any(Date),
    error: null,
  });
  expect(loggedErrors()).toEqual([]);
});

it("believes the provider, not the webhook", async () => {
  // The customer finished the page, but the money is still on its way.
  const waiting = await createTestPayment(test.core);
  await deliver(waiting, "checkout.session.completed");
  expect((await read(waiting.id))?.status).toBe("pending");

  const paid = await createTestPayment(test.core);
  settle(paid, "succeeded");
  await deliver(paid, "checkout.session.expired");
  expect((await read(paid.id))?.status).toBe("succeeded");
});

it("saves why a payment failed", async () => {
  const payment = await createTestPayment(test.core);
  settle(payment, "failed");
  await deliver(payment, "checkout.session.async_payment_failed");
  expect(await read(payment.id)).toMatchObject({
    status: "failed",
    failureCode: "card_declined",
    succeededAt: null,
  });
});

it("never takes a payment back from succeeded", async () => {
  const payment = await createTestPayment(test.core);
  settle(payment, "succeeded");
  await deliver(payment);
  for (const status of ["expired", "failed"] as const) {
    settle(payment, status);
    await deliver(payment);
  }
  expect((await read(payment.id))?.status).toBe("succeeded");
  expect(await timeline(payment.id)).toHaveLength(3);
});

it.each([
  "expired",
  "failed",
] as const)("accepts a late success after %s, and logs an error", async (status) => {
  const payment = await createTestPayment(test.core);
  settle(payment, status);
  await deliver(payment);
  expect((await read(payment.id))?.status).toBe(status);
  expect(loggedErrors()).toEqual([]);

  settle(payment, "succeeded");
  await deliver(payment);
  expect(await read(payment.id)).toMatchObject({
    status: "succeeded",
    failureCode: null,
  });
  expect(loggedErrors()).toMatchObject([{ payment_id: payment.id }]);
});

it("tries again later when the checkout isn't saved yet", async () => {
  test.fake.failNext("timeout_after");
  const payment = await createTestPayment(test.core);
  expect(payment).toMatchObject({ status: "created", providerSessionId: null });
  const providerSessionId = `cs_fake_${payment.id}`;
  test.fake.settle(providerSessionId, "succeeded");
  const job = await receive({ ...payment, providerSessionId });

  await expect(processWebhook(test.core, job)).rejects.toThrow();
  expect((await read(payment.id))?.status).toBe("created");
  expect(await readEvent(job.webhook_event_id)).toMatchObject({
    status: "received",
    tries: 1,
    error: expect.stringContaining("checkout"),
    processedAt: null,
  });

  await ensureSession(test.core, payment.id);
  await processWebhook(test.core, job);
  expect((await read(payment.id))?.status).toBe("succeeded");
  expect(await readEvent(job.webhook_event_id)).toMatchObject({
    status: "processed",
    tries: 2,
    error: null,
  });
});

it("ignores a checkout that isn't the one we saved, and payments we don't know", async () => {
  const payment = await createTestPayment(test.core);
  const other = await createTestPayment(test.core);
  settle(other, "succeeded");
  for (const about of [
    { ...payment, providerSessionId: other.providerSessionId },
    { ...payment, id: "someone-elses-order" },
  ]) {
    const job = await receive(about);
    await processWebhook(test.core, job);
    expect((await readEvent(job.webhook_event_id))?.status).toBe("ignored");
  }
  expect((await read(payment.id))?.status).toBe("pending");
});

it("keeps the event and tries again when the provider gives no clear answer", async () => {
  const payment = await createTestPayment(test.core);
  settle(payment, "succeeded");
  const job = await receive(payment);
  vi.spyOn(
    test.core.providers.get("stripe"),
    "getPayment",
  ).mockRejectedValueOnce(new ProviderUnclearError("timeout"));
  await expect(processWebhook(test.core, job)).rejects.toThrow("timeout");
  expect((await read(payment.id))?.status).toBe("pending");
  expect(await readEvent(job.webhook_event_id)).toMatchObject({
    status: "received",
    error: expect.stringContaining("timeout"),
  });
});

it("marks an event as failed after its last try, but never one that is done", async () => {
  const payment = await createTestPayment(test.core);
  const lost = await receive(payment);
  await markWebhookFailed(test.core, lost);
  expect((await readEvent(lost.webhook_event_id))?.status).toBe("failed");

  const done = await receive(payment);
  await processWebhook(test.core, done);
  await markWebhookFailed(test.core, done);
  expect((await readEvent(done.webhook_event_id))?.status).toBe("processed");
});
