import {
  executeRefund,
  getPayment,
  getPaymentHistory,
  giveUpRefund,
  markRefundFailed,
  retryRefund,
  syncPayment,
  syncRefundById,
} from "@workspace/core";
import {
  createPaidPayment,
  createTestCore,
  createTestPayment,
  createTestRefund,
  type TestCore,
} from "@workspace/core/testing";
import { apiKeys, refunds, users } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { shortId } from "@/lib/ids";
import { describeEvent } from "./describe-event";

const ANA = "ana@example.com";

// The events come from core itself, so a new name there can't go unnoticed here.
let test: TestCore;
beforeAll(async () => {
  test = await createTestCore();
  const { db } = test.core;
  await db.insert(users).values({ id: "ana", name: "Ana", email: ANA });
  await db.insert(apiKeys).values({
    id: "key_test",
    name: "Store backend",
    keyHash: "hash",
    lastFour: "abcd",
  });
});
afterAll(() => test.close());

/** The timeline as a person reads it, for one refund or for the payment itself. */
async function read(paymentId: string, refundId: string | null = null) {
  const { amount } = await getPayment(test.core, paymentId);
  const { events } = await getPaymentHistory(test.core, paymentId);
  return events
    .filter((event) => event.refundId === refundId)
    .map((event) => {
      const { title, detail } = describeEvent(event, amount);
      return `${title} | ${detail}`;
    });
}

/** A refund by a person that got no clear answer, an hour ago. */
async function refundInReview() {
  const refund = await createTestRefund(test, {}, { userId: "ana" });
  test.fake.failNextRefund("timeout_before");
  await expect(executeRefund(test.core, refund.id)).rejects.toThrow();
  await giveUpRefund(test.core, refund.id);
  await test.core.db
    .update(refunds)
    .set({
      callStartedAt: sql`${refunds.callStartedAt} - interval '1 hour'`,
      updatedAt: sql`${refunds.updatedAt} - interval '1 hour'`,
    })
    .where(eq(refunds.id, refund.id));
  return refund;
}

it("tells how a payment was paid", async () => {
  const { id } = await createPaidPayment(test);
  expect(await read(id)).toEqual([
    "Payment created | By API key Store backend",
    "Checkout link ready | Stripe opened a checkout page",
    "Paid $45.00 | Confirmed with Stripe after a webhook",
  ]);
});

it.each([
  ["failed", "Payment failed | Reason: card_declined"],
  ["expired", "Checkout link expired | The customer didn’t pay in time"],
] as const)("tells that a payment %s", async (status, line) => {
  const payment = await createTestPayment(test.core);
  test.fake.settle(payment.providerSessionId ?? "", status);
  await syncPayment(test.core, payment, "reconcile");
  expect((await read(payment.id)).at(-1)).toBe(line);
});

it("tells who made a refund, and what Stripe said", async () => {
  const { id, paymentId } = await createTestRefund(test);
  await executeRefund(test.core, id);
  expect(await read(paymentId, id)).toEqual([
    "Refund of $10.00 created | By API key Store backend",
    `Refund sent to Stripe | ${shortId(id)}, try 1`,
    "Refund confirmed | Stripe answered right away",
  ]);
});

it("tells who sent an unclear refund again", async () => {
  const { id, paymentId } = await refundInReview();
  await retryRefund(test.core, id, "ana");
  await executeRefund(test.core, id);
  expect(await read(paymentId, id)).toEqual([
    `Refund of $10.00 created | By ${ANA}`,
    `Refund sent to Stripe | ${shortId(id)}, try 1`,
    "Refund is unclear | Stripe gave no clear answer. A person has to decide.",
    `Refund sent again | ${shortId(id)}, try 2, by ${ANA}`,
    "Refund confirmed | Stripe answered right away",
  ]);
});

it("tells who marked a refund as failed", async () => {
  const { id, paymentId } = await refundInReview();
  await markRefundFailed(test.core, id, "ana");
  expect((await read(paymentId, id)).at(-1)).toBe(
    `Refund marked as failed | ${shortId(id)}, by ${ANA}`,
  );
});

it("tells why Stripe refused a refund", async () => {
  const { id, paymentId } = await createTestRefund(test);
  test.fake.startNextRefundAs("pending");
  await executeRefund(test.core, id);
  test.fake.settleRefund(id, "failed");
  await syncRefundById(test.core, id, "webhook");
  expect((await read(paymentId, id)).at(-1)).toBe(
    `Refund failed | ${shortId(id)}, reason: declined`,
  );
});
