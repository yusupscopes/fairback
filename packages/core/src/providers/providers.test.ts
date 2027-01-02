import { execFile } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { promisify } from "node:util";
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
  type RefundInput,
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

const refund = (
  paymentId: string,
  change: Partial<RefundInput> = {},
): RefundInput => ({
  refundId: newId("ref"),
  attempt: 1,
  paymentId,
  amount: 1000,
  ...change,
});

/** A paid payment of $45.00 at the fake provider. */
async function payFake() {
  const provider = createFakeProvider();
  const { sessionId } = await provider.createCheckout(checkout());
  provider.settle(sessionId, "succeeded");
  const { paymentId } = await provider.getPayment(sessionId);
  return { provider, paymentId: paymentId ?? "" };
}

/**
 * A paid payment of $45.00 at Stripe. Nobody can pay on Stripe's page in a test, and the app's key
 * may not charge a card, so this uses the Stripe CLI. Log it in to the sandbox of the key.
 */
async function payStripe(paymentMethod = "pm_card_visa") {
  const { stdout } = await promisify(execFile)("stripe", [
    "payment_intents",
    "create",
    "--amount=4500",
    "--currency=usd",
    `--payment-method=${paymentMethod}`,
    "--confirm",
    "-d",
    "automatic_payment_methods[enabled]=true",
    "-d",
    "automatic_payment_methods[allow_redirects]=never",
  ]);
  const { id } = JSON.parse(stdout.slice(stdout.indexOf("{")));
  return { provider: createStripeProvider(stripeKey), paymentId: String(id) };
}

// Both adapters must behave the same. "pnpm test:stripe" adds the real Stripe test mode, and
// fails if the key is missing or live.
const testStripe = process.env.TEST_STRIPE === "true";
const stripeKey = testStripe
  ? parseEnv(baseEnv.pick({ STRIPE_SECRET_KEY: true })).STRIPE_SECRET_KEY
  : "";

describe.each([
  {
    name: "fake",
    run: true,
    create: () => createFakeProvider(),
    pay: payFake,
  },
  {
    name: "stripe",
    run: testStripe,
    create: () => createStripeProvider(stripeKey),
    pay: () => payStripe(),
  },
])("$name adapter", ({ run, create, pay }) => {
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

  test("refunds part of a payment, and finds the refund by our own ID", async () => {
    const { provider, paymentId } = await pay();
    const input = refund(paymentId, { attempt: 2 });
    const { refundId } = input;
    expect(await provider.findRefund({ refundId, paymentId })).toBe(undefined);
    const made = await provider.createRefund(input);
    expect(made).toEqual({
      id: expect.stringMatching(/^re_/),
      attempt: 2,
      status: "succeeded",
      failureCode: null,
    });
    expect(await provider.findRefund({ refundId, paymentId })).toEqual(made);
    expect(
      await provider.findRefund({ refundId: newId("ref"), paymentId }),
    ).toBe(undefined);
  });

  test("makes one refund from repeated calls with one attempt number", async () => {
    const { provider, paymentId } = await pay();
    // For the full amount, so a second refund would be refused.
    const input = refund(paymentId, { amount: 4500 });
    const first = await provider.createRefund(input);
    expect(await provider.createRefund({ ...input })).toEqual(first);
    await expect(
      provider.createRefund({ ...input, attempt: 2 }),
    ).rejects.toMatchObject({
      name: "ProviderRejectedError",
      code: "charge_already_refunded",
    });
  });

  test("never makes two refunds, or a rejection, from two calls at once", async () => {
    const { provider, paymentId } = await pay();
    const input = refund(paymentId);
    const results = await Promise.allSettled([
      provider.createRefund(input),
      provider.createRefund(input),
    ]);
    const made = new Set<string>();
    for (const result of results) {
      if (result.status === "fulfilled") made.add(result.value.id);
      else expect(result.reason).toBeInstanceOf(ProviderUnclearError);
    }
    expect(made.size).toBe(1);
  });

  test("never calls it a rejection when a repeated refund has other values", async () => {
    const { provider, paymentId } = await pay();
    const input = refund(paymentId);
    await provider.createRefund(input);
    // The first refund exists. A rejection would free its amount for another one.
    await expect(
      provider.createRefund({ ...input, amount: 900 }),
    ).rejects.toBeInstanceOf(ProviderUnclearError);
  });

  test("rejects a refund of more than what is left", async () => {
    const { provider, paymentId } = await pay();
    await provider.createRefund(refund(paymentId, { amount: 4000 }));
    await expect(
      provider.createRefund(refund(paymentId, { amount: 501 })),
    ).rejects.toBeInstanceOf(ProviderRejectedError);
  });

  test("rejects a refund of a payment it doesn't know", async () => {
    const provider = create();
    const unknown = { name: "ProviderRejectedError", code: "resource_missing" };
    const input = refund("pi_doesnotexist");
    await expect(provider.createRefund(input)).rejects.toMatchObject(unknown);
    await expect(provider.findRefund(input)).rejects.toMatchObject(unknown);
  });
});

it.runIf(testStripe)(
  "reads a refund that Stripe hasn't finished as pending",
  async () => {
    const { provider, paymentId } = await payStripe("pm_card_pendingRefund");
    expect(await provider.createRefund(refund(paymentId))).toMatchObject({
      status: "pending",
      failureCode: null,
    });
  },
);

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

it("the fake provider can refund a payment from the seed data, up to its amount", async () => {
  const fake = createFakeProvider();
  const refund = (refundId: string, amount: number) =>
    fake.createRefund({
      refundId,
      attempt: 1,
      paymentId: "pi_fake_seed_4500_0a1b",
      amount,
    });
  expect(await refund("ref_1", 4000)).toMatchObject({ status: "succeeded" });
  await expect(refund("ref_2", 501)).rejects.toMatchObject({
    code: "invalid_request_error",
  });
  await expect(
    fake.findRefund({ refundId: "ref_1", paymentId: "pi_fake_other" }),
  ).rejects.toBeInstanceOf(ProviderRejectedError);
});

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
  let answer: { status: number; body: unknown; nextBody?: unknown } | "never" =
    "never";
  let requests: {
    url: string;
    headers: Record<string, unknown>;
    body: string;
  }[] = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const { url = "", headers } = request;
    requests.push({ url, headers, body });
    if (answer === "never") return;
    response.writeHead(answer.status, { "content-type": "application/json" });
    const isNextPage = url.includes("starting_after=");
    response.end(JSON.stringify(isNextPage ? answer.nextBody : answer.body));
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

  describe("for refunds", () => {
    const stripeRefund = (change: object) => ({
      id: "re_1",
      object: "refund",
      status: "succeeded",
      metadata: { refund_id: "ref_1", attempt: "1" },
      ...change,
    });
    const page = (data: object[], has_more = false) => ({
      object: "list",
      url: "/v1/refunds",
      has_more,
      data,
    });
    const find = { refundId: "ref_1", paymentId: "pi_1" };

    it("sends our refund ID, the attempt number and Stripe's payment ID", async () => {
      const stripe = provider();
      answer = { status: 200, body: stripeRefund({}) };
      await stripe.createRefund(refund("pi_1", { refundId: "ref_1" }));
      await stripe.createRefund(
        refund("pi_1", { refundId: "ref_1", attempt: 2 }),
      );
      expect(requests.map((sent) => sent.headers["idempotency-key"])).toEqual([
        "ref_1:1",
        "ref_1:2",
      ]);
      expect(
        Object.fromEntries(new URLSearchParams(requests[0]?.body)),
      ).toEqual({
        payment_intent: "pi_1",
        amount: "1000",
        "metadata[refund_id]": "ref_1",
        "metadata[attempt]": "1",
      });
    });

    it.each([
      ["succeeded", undefined, "succeeded", null],
      ["pending", undefined, "pending", null],
      ["requires_action", undefined, "pending", null],
      ["failed", "lost_or_stolen_card", "failed", "lost_or_stolen_card"],
      ["canceled", undefined, "failed", "canceled"],
      // A status that Stripe adds later must not count as the end.
      ["something_new", undefined, "pending", null],
    ])("reads a %s refund (%s) as %s", async (status, failure_reason, expected, failureCode) => {
      const stripe = provider();
      answer = { status: 200, body: stripeRefund({ status, failure_reason }) };
      expect(await stripe.createRefund(refund("pi_1"))).toEqual({
        id: "re_1",
        attempt: 1,
        status: expected,
        failureCode,
      });
    });

    it.each([
      // An earlier call with this key arrived, so the refund may exist.
      [400, "idempotency_error"],
      [408, "api_error"],
      [409, "invalid_request_error"],
      [424, "api_error"],
      [429, "invalid_request_error"],
      [500, "api_error"],
    ])("never takes %i %s for a refusal, because that frees the amount", async (status, type) => {
      const stripe = provider();
      errorAnswer(status, { type, message: "private" });
      const failure = await stripe.createRefund(refund("pi_1")).catch((e) => e);
      expect(failure).toBeInstanceOf(ProviderUnclearError);
      expect(failure.message).not.toContain("private");
    });

    it("looks through every page", async () => {
      const stripe = provider();
      answer = {
        status: 200,
        body: page([stripeRefund({ id: "re_other", metadata: {} })], true),
        nextBody: page([stripeRefund({ id: "re_ours" })]),
      };
      expect(await stripe.findRefund(find)).toMatchObject({ id: "re_ours" });
      expect(requests).toHaveLength(2);
      expect(requests[0]?.url).toContain("payment_intent=pi_1");
    });

    it("prefers a refund that didn't fail, after a person sent it again", async () => {
      const stripe = provider();
      answer = {
        status: 200,
        body: page([
          stripeRefund({ id: "re_failed", status: "failed" }),
          stripeRefund({ id: "re_paid" }),
        ]),
      };
      expect(await stripe.findRefund(find)).toMatchObject({ id: "re_paid" });
    });

    it("finds the newest attempt when all of them failed", async () => {
      const stripe = provider();
      const failed = (attempt: string) =>
        stripeRefund({
          id: `re_${attempt}`,
          status: "failed",
          metadata: { refund_id: "ref_1", attempt },
        });
      answer = { status: 200, body: page([failed("1"), failed("2")]) };
      expect(await stripe.findRefund(find)).toMatchObject({
        id: "re_2",
        attempt: 2,
      });
    });

    it("gives no answer when it can't read the list", async () => {
      const stripe = provider();
      errorAnswer(500, { type: "api_error", message: "private" });
      await expect(stripe.findRefund(find)).rejects.toBeInstanceOf(
        ProviderUnclearError,
      );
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
