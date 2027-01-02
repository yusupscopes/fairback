import { createHmac, randomUUID } from "node:crypto";
import { createTestDb } from "@workspace/db/testing";
import type { Core } from "./context";
import { createJobs } from "./jobs";
import { createLogger } from "./logger";
import { type OrderFacts, saveOrder } from "./orders";
import {
  createPayment,
  getPayment,
  type NewPayment,
  syncPayment,
} from "./payments";
import {
  createFakeProvider,
  createProviders,
  createStripeProvider,
  type ProviderName,
} from "./providers";
import { createRefund, type NewRefund, type RefundCreator } from "./refunds";

const WEBHOOK_SECRET = "whsec_test";

/**
 * Everything the core functions need, with a real Postgres and the fake provider. As "stripe", the
 * fake also checks webhooks with the real Stripe adapter, which needs no network for that.
 */
export async function createTestCore(name: ProviderName = "fake") {
  const { db, url, close } = await createTestDb();
  const logs: string[] = [];
  const logger = createLogger("test", { write: (line) => logs.push(line) });
  const jobs = createJobs({ databaseUrl: url, logger });
  await jobs.start();
  const fake = createFakeProvider();
  const { verifyWebhook, readWebhook } = createStripeProvider("sk_test_local", {
    webhookSecret: WEBHOOK_SECRET,
  });
  const provider =
    name === "stripe" ? { ...fake, name, verifyWebhook, readWebhook } : fake;
  const providers = createProviders([provider], { USD: name });

  return {
    core: { db, jobs, logger, providers },
    fake,
    logs,
    url,
    close: async () => {
      await jobs.stop();
      await close();
    },
  };
}

export type TestCore = Awaited<ReturnType<typeof createTestCore>>;

/** Creates a payment of $45.00. */
export async function createTestPayment(
  core: Core,
  change: Partial<NewPayment> = {},
) {
  const { payment } = await createPayment(core, {
    apiKeyId: "key_test",
    idempotency: { key: randomUUID(), requestHash: "hash" },
    payment: {
      amount: 4500,
      currency: "USD",
      orderId: null,
      customerId: null,
      description: null,
      metadata: {},
      successUrl: "https://shop.example/thanks",
      cancelUrl: "https://shop.example/cart",
      ...change,
    },
  });
  return payment;
}

/** Creates a payment of $45.00 that the customer has paid. */
export async function createPaidPayment(
  { core, fake }: TestCore,
  change: Partial<NewPayment> = {},
) {
  const payment = await createTestPayment(core, change);
  fake.settle(payment.providerSessionId ?? "", "succeeded");
  await syncPayment(core, payment, "webhook");
  return getPayment(core, payment.id);
}

/** Creates a delivered order with a mug of $24.00 and a lamp of $16.00, and its paid payment. */
export async function createPaidOrder(
  test: TestCore,
  {
    deliveredDaysAgo = 5,
    mugPrice = 2400,
    ...change
  }: Partial<OrderFacts> & {
    deliveredDaysAgo?: number;
    mugPrice?: number;
  } = {},
) {
  const { order } = await saveOrder(test.core, {
    id: `ord_${randomUUID()}`,
    customerId: `cust_${randomUUID()}`,
    currency: "USD",
    items: [
      { sku: "mug", name: "Mug", amount: mugPrice, final_sale: false },
      { sku: "lamp", name: "Lamp", amount: 1600, final_sale: false },
    ],
    shippingFee: 500,
    shippedAt: null,
    deliveredAt: new Date(Date.now() - deliveredDaysAgo * 24 * 60 * 60 * 1000),
    ...change,
  });
  const payment = await createPaidPayment(test, {
    amount: order.items.reduce(
      (sum, { amount }) => sum + amount,
      order.shippingFee,
    ),
    orderId: order.id,
    customerId: order.customerId,
  });
  return { order, payment };
}

/** Creates a refund of $10.00 without sending it to the provider, on a new payment by default. */
export async function createTestRefund(
  test: TestCore,
  change: Partial<NewRefund> = {},
  creator: RefundCreator = { apiKeyId: "key_test" },
) {
  const { refund } = await createRefund(test.core, {
    ...creator,
    idempotency: { key: randomUUID(), requestHash: "hash" },
    refund: {
      paymentId: change.paymentId ?? (await createPaidPayment(test)).id,
      amount: 1000,
      reason: "Damaged",
      ...change,
    },
  });
  return refund;
}

/** The body of a Stripe webhook about a refund. Without an ID, it was made in Stripe's dashboard. */
export const refundWebhook = (
  refundId: string | null,
  type = "refund.updated",
) =>
  JSON.stringify({
    id: `evt_${randomUUID()}`,
    object: "event",
    type,
    data: {
      object: {
        id: `re_${randomUUID()}`,
        object: "refund",
        metadata: refundId === null ? {} : { refund_id: refundId },
      },
    },
  });

/** The body of a Stripe webhook about a checkout. */
export const checkoutWebhook = (
  payment: { id: string; providerSessionId: string | null },
  type = "checkout.session.completed",
) =>
  JSON.stringify({
    id: `evt_${randomUUID()}`,
    object: "event",
    type,
    data: {
      object: {
        id: payment.providerSessionId,
        object: "checkout.session",
        client_reference_id: payment.id,
      },
    },
  });

/** Signs a webhook body the way Stripe does. */
export function signWebhook(
  body: string,
  { secret = WEBHOOK_SECRET, sentAt = Date.now() } = {},
) {
  const seconds = Math.floor(sentAt / 1000);
  const signature = createHmac("sha256", secret)
    .update(`${seconds}.${body}`)
    .digest("hex");
  return `t=${seconds},v1=${signature}`;
}
