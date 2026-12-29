import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import Stripe from "stripe";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { baseEnv, parseEnv } from "../env";
import { newId } from "../ids";
import {
  type CheckoutInput,
  createFakeProvider,
  createProviders,
  createStripeProvider,
  ProviderRejectedError,
  ProviderSetupError,
  ProviderUnclearError,
} from ".";

const checkout = (change: Partial<CheckoutInput> = {}): CheckoutInput => ({
  paymentId: newId("pay"),
  amount: 4500,
  currency: "USD",
  description: "Order 1042",
  successUrl: "https://shop.example/thanks",
  cancelUrl: "https://shop.example/cart",
  expiresAt: new Date(Date.now() + 60 * 60 * 1000),
  ...change,
});

// Both adapters must behave the same. "pnpm test:stripe" adds the real Stripe test mode, and
// fails if the key is missing or live.
const testStripe = process.env.TEST_STRIPE === "true";
const stripeKey = testStripe
  ? parseEnv(baseEnv.pick({ STRIPE_SECRET_KEY: true })).STRIPE_SECRET_KEY
  : "";

describe.each([
  { name: "fake", run: true, create: () => createFakeProvider() },
  {
    name: "stripe",
    run: testStripe,
    create: () => createStripeProvider(stripeKey),
  },
])("$name adapter", ({ run, create }) => {
  const test = it.runIf(run);

  test("creates a checkout page that ends when we asked", async () => {
    const input = checkout();
    const session = await create().createCheckout(input);
    expect(session.sessionId).toMatch(/^cs_/);
    expect(session.url).toMatch(/^https:\/\//);
    expect(session.expiresAt.getTime()).toBe(
      Math.floor(input.expiresAt.getTime() / 1000) * 1000,
    );
  });

  test("gives the same session for a repeated call", async () => {
    const provider = create();
    const input = checkout();
    const first = await provider.createCheckout(input);
    expect(await provider.createCheckout({ ...input })).toEqual(first);
  });

  test("never makes two sessions, or a rejection, from two calls at once", async () => {
    const provider = create();
    const input = checkout();
    const results = await Promise.allSettled([
      provider.createCheckout(input),
      provider.createCheckout(input),
    ]);
    const sessions = new Set<string>();
    for (const result of results) {
      if (result.status === "fulfilled") sessions.add(result.value.sessionId);
      else expect(result.reason).toBeInstanceOf(ProviderUnclearError);
    }
    expect(sessions.size).toBe(1);
  });

  test("refuses a repeated call with other values", async () => {
    const provider = create();
    const input = checkout();
    await provider.createCheckout(input);
    await expect(
      provider.createCheckout({ ...input, amount: 9900 }),
    ).rejects.toBeInstanceOf(ProviderRejectedError);
  });

  test("T4: says that a new, unpaid checkout is pending", async () => {
    const provider = create();
    const { sessionId } = await provider.createCheckout(checkout());
    expect(await provider.getPayment(sessionId)).toMatchObject({
      sessionId,
      status: "pending",
    });
  });

  test("rejects an amount that is too small", async () => {
    await expect(
      create().createCheckout(checkout({ amount: 1 })),
    ).rejects.toMatchObject({
      name: "ProviderRejectedError",
      code: "amount_too_small",
    });
  });

  test("rejects a session it doesn't know", async () => {
    await expect(
      create().getPayment("cs_test_doesnotexist"),
    ).rejects.toMatchObject({
      name: "ProviderRejectedError",
      code: "resource_missing",
    });
  });

  test("accepts the longest description, and none at all", async () => {
    const provider = create();
    await provider.createCheckout(checkout({ description: "é✓".repeat(250) }));
    await provider.createCheckout(checkout({ description: null }));
  });
});

it.runIf(testStripe)(
  "gets a page from Stripe that shows the price in USD only",
  async () => {
    const { sessionId } = await createStripeProvider(stripeKey).createCheckout(
      checkout(),
    );
    const session = await new Stripe(stripeKey).checkout.sessions.retrieve(
      sessionId,
    );
    expect(session).toMatchObject({
      adaptive_pricing: { enabled: false },
      currency: "usd",
      amount_total: 4500,
    });
  },
);

describe("fake adapter faults", () => {
  it("times out before doing the work", async () => {
    const fake = createFakeProvider();
    fake.failNext("timeout_before");
    await expect(fake.createCheckout(checkout())).rejects.toBeInstanceOf(
      ProviderUnclearError,
    );
    expect(fake.sessions.size).toBe(0);
  });

  it("times out after doing the work, and a repeated call finds it", async () => {
    const fake = createFakeProvider();
    const input = checkout();
    fake.failNext("timeout_after");
    await expect(fake.createCheckout(input)).rejects.toBeInstanceOf(
      ProviderUnclearError,
    );
    expect(fake.sessions.size).toBe(1);
    await fake.createCheckout(input);
    expect(fake.sessions.size).toBe(1);
  });
});

describe("stripe adapter answers", () => {
  // A local stand-in for Stripe's server, for answers that test mode can't give on request.
  let answer: { status: number; body: unknown } | "never" = "never";
  let requests: { headers: Record<string, unknown>; body: string }[] = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    requests.push({ headers: request.headers, body });
    if (answer === "never") return;
    response.writeHead(answer.status, { "content-type": "application/json" });
    response.end(JSON.stringify(answer.body));
  });
  beforeAll(
    () => new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready)),
  );
  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });

  const provider = () => {
    requests = [];
    return createStripeProvider("sk_test_local", {
      host: "127.0.0.1",
      port: (server.address() as AddressInfo).port,
      protocol: "http",
      timeout: 300,
    });
  };
  const errorAnswer = (status: number, error: object) => {
    answer = { status, body: { error } };
  };

  it.each([
    [409, { type: "invalid_request_error", code: "idempotency_key_in_use" }],
    [429, { type: "invalid_request_error", code: "rate_limit" }],
    [500, { type: "api_error" }],
    [503, { type: "api_error" }],
  ])("treats %i as no clear answer, and doesn't call again", async (status, error) => {
    const stripe = provider();
    errorAnswer(status, { ...error, message: "private details" });
    const failure = await stripe.createCheckout(checkout()).catch((e) => e);
    expect(failure).toBeInstanceOf(ProviderUnclearError);
    expect(JSON.stringify([failure.message, failure])).not.toContain("private");
    expect(requests).toHaveLength(1);
  });

  it("treats a timeout as no clear answer", async () => {
    const stripe = provider();
    answer = "never";
    await expect(stripe.createCheckout(checkout())).rejects.toBeInstanceOf(
      ProviderUnclearError,
    );
  });

  it.each([400, 402, 404])("treats %i as a rejection", async (status) => {
    const stripe = provider();
    errorAnswer(status, { type: "invalid_request_error", message: "private" });
    const failure = await stripe.createCheckout(checkout()).catch((e) => e);
    expect(failure).toBeInstanceOf(ProviderRejectedError);
    expect(failure.message).not.toContain("private");
  });

  it.each([
    401, 403,
  ])("treats %i as a problem with our key, to try again later", async (status) => {
    const stripe = provider();
    errorAnswer(status, { type: "invalid_request_error", message: "private" });
    const failure = await stripe.createCheckout(checkout()).catch((e) => e);
    expect(failure).toBeInstanceOf(ProviderSetupError);
    expect(failure).toBeInstanceOf(ProviderUnclearError);
    expect(failure.message).not.toContain("private");
  });

  it("sends our payment ID as the idempotency key", async () => {
    const stripe = provider();
    const input = checkout();
    errorAnswer(500, { type: "api_error" });
    await stripe.createCheckout(input).catch(() => {});
    expect(requests[0]?.headers["idempotency-key"]).toBe(input.paymentId);
  });

  it("tells Stripe not to show the price in the customer's own currency", async () => {
    const stripe = provider();
    errorAnswer(500, { type: "api_error" });
    await stripe.createCheckout(checkout()).catch(() => {});
    const sent = new URLSearchParams(requests[0]?.body);
    expect(sent.get("adaptive_pricing[enabled]")).toBe("false");
    expect(sent.get("line_items[0][price_data][currency]")).toBe("usd");
  });

  it.each([
    ["open", "unpaid", null, "pending"],
    ["complete", "paid", "succeeded", "succeeded"],
    // The customer finished, but a slow payment method hasn't paid yet.
    ["complete", "unpaid", "processing", "pending"],
    ["complete", "unpaid", "requires_payment_method", "failed"],
    ["complete", "unpaid", "canceled", "failed"],
    ["expired", "unpaid", null, "expired"],
  ])("reads a %s, %s session (%s) as %s", async (status, paid, intent, expected) => {
    const stripe = provider();
    answer = {
      status: 200,
      body: {
        id: "cs_test_1",
        object: "checkout.session",
        status,
        payment_status: paid,
        payment_intent: intent && {
          id: "pi_1",
          object: "payment_intent",
          status: intent,
          last_payment_error: { code: "card_declined", message: "private" },
        },
      },
    };
    expect(await stripe.getPayment("cs_test_1")).toMatchObject({
      sessionId: "cs_test_1",
      paymentId: intent ? "pi_1" : null,
      status: expected,
      failureCode: expected === "failed" ? "card_declined" : null,
    });
  });
});

describe("the currency table", () => {
  it("sends USD to Stripe", () => {
    const stripe = createStripeProvider("sk_test_local");
    const providers = createProviders([stripe, createFakeProvider()]);
    expect(providers.forCurrency("USD").name).toBe("stripe");
  });

  it("fails clearly when a provider isn't loaded", () => {
    expect(() => createProviders([]).get("fake")).toThrow(/fake.*not loaded/);
  });
});
