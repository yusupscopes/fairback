import {
  type Checkout,
  type CheckoutInput,
  type PaymentProvider,
  type ProviderPayment,
  ProviderRejectedError,
  ProviderSetupError,
  ProviderUnclearError,
} from "./types";

export type Fault = "timeout_before" | "timeout_after" | "bad_key";

/** Behaves like Stripe, but keeps everything in memory. For tests, evals and seed data. */
export function createFakeProvider() {
  const calls: CheckoutInput[] = [];
  const sessions = new Map<string, ProviderPayment>();
  const answers = new Map<string, { request: string; checkout: Checkout }>();
  let nextFault: Fault | undefined;

  function openSession(input: CheckoutInput): Checkout {
    const request = JSON.stringify(input);
    const saved = answers.get(input.paymentId);
    if (saved) {
      if (saved.request === request) return saved.checkout;
      throw new ProviderRejectedError("idempotency_error");
    }
    if (input.amount < 50) throw new ProviderRejectedError("amount_too_small");

    const sessionId = `cs_fake_${input.paymentId}`;
    const seconds = Math.floor(input.expiresAt.getTime() / 1000);
    const checkout = {
      sessionId,
      url: `https://checkout.fake.invalid/${sessionId}`,
      expiresAt: new Date(seconds * 1000),
    };
    answers.set(input.paymentId, { request, checkout });
    sessions.set(sessionId, {
      sessionId,
      paymentId: null,
      status: "pending",
      failureCode: null,
    });
    return checkout;
  }

  return {
    name: "fake",
    /** Every `createCheckout` call, for tests. */
    calls,
    sessions,
    /** Makes the next `createCheckout` fail, before or after it does the work. */
    failNext(fault: Fault) {
      nextFault = fault;
    },

    /** Ends a checkout, as if the customer paid or didn't. */
    settle(sessionId: string, status: "succeeded" | "failed" | "expired") {
      const session = sessions.get(sessionId);
      if (!session) throw new Error(`There is no session ${sessionId}`);
      session.status = status;
      session.failureCode = status === "failed" ? "card_declined" : null;
      if (status !== "expired") {
        session.paymentId = sessionId.replace("cs_fake_", "pi_fake_");
      }
    },

    async createCheckout(input) {
      calls.push(input);
      const fault = nextFault;
      nextFault = undefined;
      if (fault === "bad_key") throw new ProviderSetupError("bad_key");
      if (fault === "timeout_before") throw new ProviderUnclearError("timeout");
      const checkout = openSession(input);
      if (fault === "timeout_after") throw new ProviderUnclearError("timeout");
      return checkout;
    },

    async getPayment(sessionId) {
      const payment = sessions.get(sessionId);
      if (!payment) throw new ProviderRejectedError("resource_missing");
      return { ...payment };
    },

    // Nothing sends webhooks for the fake provider, so none can be real.
    verifyWebhook: () => undefined,
  } satisfies PaymentProvider & Record<string, unknown>;
}

export type FakeProvider = ReturnType<typeof createFakeProvider>;
