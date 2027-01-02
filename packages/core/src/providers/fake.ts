import {
  type Checkout,
  type CheckoutInput,
  chooseRefund,
  type PaymentProvider,
  type ProviderPayment,
  type ProviderRefund,
  ProviderRejectedError,
  ProviderSetupError,
  ProviderUnclearError,
  type RefundInput,
} from "./types";

export type Fault = "timeout_before" | "timeout_after" | "bad_key";

/** Payments from `pnpm seed` carry their amount here, because nobody created them in this process. */
const SEEDED = /^pi_fake_seed_(\d+)_/;
const paidId = (paymentId: string) => `pi_fake_${paymentId}`;

/** Behaves like Stripe, but keeps everything in memory. For tests, evals and seed data. */
export function createFakeProvider() {
  const calls: CheckoutInput[] = [];
  const sessions = new Map<string, ProviderPayment>();
  const answers = new Map<string, { request: string; checkout: Checkout }>();
  const refundCalls: RefundInput[] = [];
  /** Each refund, by the idempotency key that made it. */
  const refunds = new Map<string, ProviderRefund & RefundInput>();
  const down = new Set<"createRefund" | "findRefund">();
  let nextFault: Fault | undefined;
  let nextRefundStatus: ProviderRefund["status"] = "succeeded";
  let nextRefundFault: Exclude<Fault, "bad_key"> | undefined;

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

  const read = ({ id, attempt, status, failureCode }: ProviderRefund) => ({
    id,
    attempt,
    status,
    failureCode,
  });

  function refund(
    input: RefundInput,
    status: ProviderRefund["status"],
  ): ProviderRefund {
    const { refundId, attempt, paymentId, amount } = input;
    const key = `${refundId}:${attempt}`;
    const saved = refunds.get(key);
    if (saved) {
      if (saved.amount === amount && saved.paymentId === paymentId)
        return read(saved);
      throw new ProviderUnclearError("idempotency_error");
    }
    const left = leftToRefund(paymentId);
    if (left === 0) throw new ProviderRejectedError("charge_already_refunded");
    if (amount > left) throw new ProviderRejectedError("invalid_request_error");
    const made = {
      ...input,
      id: `re_fake_${key}`,
      status,
      failureCode: null,
    };
    refunds.set(key, made);
    return read(made);
  }

  function leftToRefund(paymentId: string) {
    const payment = calls.find((call) => paidId(call.paymentId) === paymentId);
    const amount = payment?.amount ?? Number(SEEDED.exec(paymentId)?.[1]);
    if (Number.isNaN(amount))
      throw new ProviderRejectedError("resource_missing");
    let left = amount;
    for (const made of refunds.values()) {
      if (made.paymentId === paymentId && made.status !== "failed")
        left -= made.amount;
    }
    return left;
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
        session.paymentId = paidId(sessionId.replace("cs_fake_", ""));
      }
    },

    /** Every `createRefund` call, for tests. */
    refundCalls,
    refunds,
    /** While a name is in here, that call never gets an answer. */
    down,
    /** The next new refund starts with this status, instead of `succeeded`. */
    startNextRefundAs(status: ProviderRefund["status"]) {
      nextRefundStatus = status;
    },
    /** Makes the next `createRefund` fail, before or after it does the work. */
    failNextRefund(fault: Exclude<Fault, "bad_key">) {
      nextRefundFault = fault;
    },

    /** Changes the status of our refund, as Stripe does later for slow or returned ones. */
    settleRefund(refundId: string, status: ProviderRefund["status"]) {
      const made = [...refunds.values()].filter(
        (item) => item.refundId === refundId,
      );
      if (made.length === 0) throw new Error(`There is no refund ${refundId}`);
      for (const item of made) {
        item.status = status;
        item.failureCode = status === "failed" ? "declined" : null;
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

    async createRefund(input) {
      refundCalls.push(input);
      const fault = down.has("createRefund")
        ? "timeout_before"
        : nextRefundFault;
      nextRefundFault = undefined;
      const status = nextRefundStatus;
      nextRefundStatus = "succeeded";
      if (fault === "timeout_before") throw new ProviderUnclearError("timeout");
      const made = refund(input, status);
      if (fault === "timeout_after") throw new ProviderUnclearError("timeout");
      return made;
    },

    async findRefund({ refundId, paymentId }) {
      if (down.has("findRefund")) throw new ProviderUnclearError("timeout");
      leftToRefund(paymentId);
      const ours = [...refunds.values()].filter(
        (item) => item.refundId === refundId && item.paymentId === paymentId,
      );
      return chooseRefund(ours.map(read));
    },

    // Nothing sends webhooks for the fake provider, so none can be real.
    verifyWebhook: () => undefined,
    readWebhook: () => ({}),
  } satisfies PaymentProvider & Record<string, unknown>;
}

export type FakeProvider = ReturnType<typeof createFakeProvider>;
