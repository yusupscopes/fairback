import { createHmac, randomUUID } from "node:crypto";
import { createTestDb } from "@workspace/db/testing";
import type { Core } from "./context";
import { createJobs } from "./jobs";
import { createLogger } from "./logger";
import { createPayment } from "./payments";
import {
  createFakeProvider,
  createProviders,
  createStripeProvider,
  type ProviderName,
} from "./providers";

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
  const { verifyWebhook } = createStripeProvider("sk_test_local", {
    webhookSecret: WEBHOOK_SECRET,
  });
  const provider = name === "stripe" ? { ...fake, name, verifyWebhook } : fake;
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
export async function createTestPayment(core: Core) {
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
    },
  });
  return payment;
}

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
