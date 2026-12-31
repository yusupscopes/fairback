import {
  payments,
  refunds,
  timelineEvents,
  webhookEvents,
} from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { ensureSession, type Payment } from "./payments";
import { ProviderUnclearError } from "./providers";
import { executeRefund, giveUpRefund } from "./refunds";
import {
  checkoutWebhook,
  createTestCore,
  createTestPayment,
  createTestRefund,
  refundWebhook,
  signWebhook,
  type TestCore,
} from "./testing";
import {
  markWebhookFailed,
  processWebhook,
  processWebhookAgain,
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
const receive = (payment: Payment, type?: string) =>
  receiveBody(checkoutWebhook(payment, type));
async function receiveBody(body: string): Promise<WebhookJob> {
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

it("processes a failed event again, once, and leaves the others alone", async () => {
  const payment = await createTestPayment(test.core);
  settle(payment, "succeeded");
  const job = await receive(payment);
  const id = job.webhook_event_id;
  const countJobs = async () => {
    const { rows } = await test.core.db.execute(sql`
      SELECT data FROM pgboss.job
       WHERE name = 'webhook.process' AND (data->>'webhook_event_id')::int = ${id}`);
    expect(rows).toSatisfy((all: typeof rows) =>
      all.every(({ data }) => JSON.stringify(data) === JSON.stringify(job)),
    );
    return rows.length;
  };
  // It is still being worked on, so there is nothing to do.
  await processWebhookAgain(test.core, id);
  expect(await countJobs()).toBe(1);

  await markWebhookFailed(test.core, job);
  await Promise.all([1, 2, 3].map(() => processWebhookAgain(test.core, id)));
  expect(await countJobs()).toBe(2);
  expect(await readEvent(id)).toMatchObject({ status: "received", tries: 0 });

  await processWebhook(test.core, job);
  await processWebhookAgain(test.core, id);
  expect(await countJobs()).toBe(2);
  expect((await read(payment.id))?.status).toBe("succeeded");
});

const deliverRefund = async (id: string, type?: string) =>
  processWebhook(test.core, await receiveBody(refundWebhook(id, type)));
const readRefund = async (id: string) => {
  const [row] = await test.core.db
    .select({ refund: refunds, reserved: payments.amountRefundReserved })
    .from(refunds)
    .innerJoin(payments, eq(payments.id, refunds.paymentId))
    .where(eq(refunds.id, id));
  return { ...row?.refund, reserved: row?.reserved };
};
/** A refund that Stripe accepted but hasn't finished. */
async function refundOnItsWay() {
  const { id } = await createTestRefund(test);
  test.fake.startNextRefundAs("pending");
  await executeRefund(test.core, id);
  return id;
}

it.each([
  ["succeeded", "refund.updated", null, 1000],
  ["failed", "refund.failed", "declined", 0],
] as const)("a webhook moves a refund to %s", async (status, type, failureCode, reserved) => {
  const id = await refundOnItsWay();
  expect(await readRefund(id)).toMatchObject({ status: "processing" });
  test.fake.settleRefund(id, status);
  const job = await receiveBody(refundWebhook(id, type));
  await processWebhook(test.core, job);
  expect(await readRefund(id)).toMatchObject({ status, failureCode, reserved });
  expect((await readEvent(job.webhook_event_id))?.status).toBe("processed");
});

it("believes the provider about a refund, not the webhook", async () => {
  const id = await refundOnItsWay();
  await deliverRefund(id, "refund.failed");
  expect(await readRefund(id)).toMatchObject({
    status: "processing",
    reserved: 1000,
  });
});

it("gives the amount back when the bank returns a finished refund, once", async () => {
  const id = await refundOnItsWay();
  test.fake.settleRefund(id, "succeeded");
  await deliverRefund(id);
  test.fake.settleRefund(id, "failed");
  await deliverRefund(id, "refund.failed");
  await deliverRefund(id, "refund.updated");
  expect(await readRefund(id)).toMatchObject({
    status: "failed",
    failureCode: "declined",
    reserved: 0,
  });
});

it("a webhook solves a refund that waits for a person", async () => {
  const { id } = await createTestRefund(test);
  test.fake.failNextRefund("timeout_after");
  await expect(executeRefund(test.core, id)).rejects.toThrow();
  await giveUpRefund(test.core, id);
  await deliverRefund(id, "refund.created");
  expect((await readRefund(id)).status).toBe("succeeded");
});

it("shows why a refund that Stripe paid after all can't be saved yet", async () => {
  const { id, paymentId } = await createTestRefund(test, { amount: 4500 });
  test.fake.failNextRefund("timeout_after");
  await expect(executeRefund(test.core, id)).rejects.toThrow();
  await test.core.db
    .update(refunds)
    .set({ status: "failed" })
    .where(eq(refunds.id, id));
  // Another refund has used the amount.
  const job = await receiveBody(refundWebhook(id));
  await expect(processWebhook(test.core, job)).rejects.toThrow();
  expect(await readEvent(job.webhook_event_id)).toMatchObject({
    status: "received",
    error: expect.stringContaining("another refund"),
  });

  await test.core.db
    .update(payments)
    .set({ amountRefundReserved: 0 })
    .where(eq(payments.id, paymentId));
  await processWebhook(test.core, job);
  expect(await readRefund(id)).toMatchObject({
    status: "succeeded",
    reserved: 4500,
  });
});

it("tries again later when the provider doesn't show the refund yet", async () => {
  const { id } = await createTestRefund(test);
  const job = await receiveBody(refundWebhook(id, "refund.created"));
  await expect(processWebhook(test.core, job)).rejects.toThrow();
  expect(await readEvent(job.webhook_event_id)).toMatchObject({
    status: "received",
    error: expect.stringContaining("refund"),
  });
});

it("ignores a refund that this database doesn't have", async () => {
  const job = await receiveBody(refundWebhook("ref_unknown"));
  await processWebhook(test.core, job);
  expect((await readEvent(job.webhook_event_id))?.status).toBe("ignored");
});
