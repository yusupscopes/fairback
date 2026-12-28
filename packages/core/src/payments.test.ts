import { payments, timelineEvents } from "@workspace/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { hashRequest } from "./idempotency";
import { createPayment, ensureSession } from "./payments";
import {
  type CheckoutInput,
  createProviders,
  ProviderRejectedError,
} from "./providers";
import { createTestCore, type TestCore } from "./testing";

let test: TestCore;
beforeAll(async () => {
  test = await createTestCore();
});
afterAll(() => test.close());

it.each([
  "accepts",
  "refuses",
])("keeps a payment that succeeded while the provider was called, when it %s", async (answer) => {
  const { core, fake } = test;
  fake.failNext("timeout_before");
  const { payment } = await createPayment(core, {
    apiKeyId: "key_test",
    idempotency: { key: answer, requestHash: "hash" },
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
  expect(payment.status).toBe("created");

  // Someone else finishes the payment during the call.
  const createCheckout = async (input: CheckoutInput) => {
    await core.db
      .update(payments)
      .set({ status: "succeeded" })
      .where(eq(payments.id, payment.id));
    if (answer === "refuses") throw new ProviderRejectedError("refused");
    return fake.createCheckout(input);
  };
  const providers = createProviders([{ ...fake, createCheckout }], {
    USD: "fake",
  });
  await ensureSession({ ...core, providers }, payment.id);

  const [saved] = await core.db
    .select()
    .from(payments)
    .where(eq(payments.id, payment.id));
  expect(saved).toMatchObject({
    status: "succeeded",
    failureCode: null,
    providerSessionId: null,
  });
  const events = await core.db
    .select({ type: timelineEvents.type })
    .from(timelineEvents)
    .where(eq(timelineEvents.paymentId, payment.id));
  expect(events).toEqual([{ type: "payment.created" }]);
});

it("gives another hash for another method, path or body", () => {
  const hash = hashRequest("POST", "/v1/payments", "{}");
  expect(hash).toMatch(/^[0-9a-f]{64}$/);
  expect(hashRequest("POST", "/v1/payments", "{}")).toBe(hash);
  expect(hashRequest("PUT", "/v1/payments", "{}")).not.toBe(hash);
  expect(hashRequest("POST", "/v1/refunds", "{}")).not.toBe(hash);
  expect(hashRequest("POST", "/v1/payments", "{ }")).not.toBe(hash);
});
