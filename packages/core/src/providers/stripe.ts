import Stripe from "stripe";
import {
  type PaymentProvider,
  type ProviderPayment,
  ProviderRejectedError,
  ProviderSetupError,
  ProviderUnclearError,
  type ProviderWebhook,
} from "./types";

/**
 * 409 means that another call with the same key is still running, and 429 means "too many calls".
 * Neither says anything about the payment, so both count as "no clear answer".
 */
const UNCLEAR_STATUSES = [409, 429];
/** Our key is wrong, or lacks a permission. */
const SETUP_STATUSES = [401, 403];

/** Keeps only Stripe's error code. The full error holds the response, which must not be logged. */
function toProviderError(error: unknown) {
  if (!(error instanceof Stripe.errors.StripeError)) return error;
  const { statusCode } = error;
  const code = error.code ?? error.rawType ?? error.type;
  if (statusCode === undefined) return new ProviderUnclearError(code);
  if (SETUP_STATUSES.includes(statusCode)) return new ProviderSetupError(code);
  const isRejection =
    statusCode >= 400 &&
    statusCode < 500 &&
    !UNCLEAR_STATUSES.includes(statusCode);
  return isRejection
    ? new ProviderRejectedError(code)
    : new ProviderUnclearError(code);
}

async function ask<T>(call: Promise<T>): Promise<T> {
  try {
    return await call;
  } catch (error) {
    throw toProviderError(error);
  }
}

function readStatus(
  session: Stripe.Checkout.Session,
  intent: Stripe.PaymentIntent | null,
): ProviderPayment["status"] {
  if (session.payment_status === "paid") return "succeeded";
  if (session.status === "expired") return "expired";
  // The customer finished the page, but a slow payment method then failed.
  const failed =
    session.status === "complete" &&
    (intent?.status === "requires_payment_method" ||
      intent?.status === "canceled");
  return failed ? "failed" : "pending";
}

/** Finds the checkout an event is about. Other apps on the same Stripe account send events too. */
function readCheckout(event: Stripe.Event): ProviderWebhook["checkout"] {
  switch (event.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded":
    case "checkout.session.async_payment_failed":
    case "checkout.session.expired": {
      const { id, client_reference_id } = event.data.object;
      return client_reference_id
        ? { paymentId: client_reference_id, sessionId: id }
        : undefined;
    }
  }
}

export function createStripeProvider(
  secretKey: string,
  {
    webhookSecret,
    ...config
  }: Stripe.StripeConfig & { webhookSecret?: string } = {},
): PaymentProvider {
  const stripe = new Stripe(secretKey, {
    timeout: 10_000,
    // Our own jobs decide when to call again.
    maxNetworkRetries: 0,
    ...config,
  });

  return {
    name: "stripe",

    async createCheckout(input) {
      const metadata = { payment_id: input.paymentId };
      const session = await ask(
        stripe.checkout.sessions.create(
          {
            mode: "payment",
            // Otherwise Stripe can show and charge the price in the customer's own currency.
            adaptive_pricing: { enabled: false },
            client_reference_id: input.paymentId,
            metadata,
            payment_intent_data: { metadata },
            line_items: [
              {
                quantity: 1,
                price_data: {
                  currency: input.currency.toLowerCase(),
                  unit_amount: input.amount,
                  product_data: { name: input.description || "Payment" },
                },
              },
            ],
            success_url: input.successUrl,
            cancel_url: input.cancelUrl,
            expires_at: Math.floor(input.expiresAt.getTime() / 1000),
            // Labels these sessions in Stripe's dashboard.
            integration_identifier: "fairback_qhzmwtkv",
          },
          { idempotencyKey: input.paymentId },
        ),
      );
      if (!session.url) throw new ProviderUnclearError("no_checkout_url");
      return {
        sessionId: session.id,
        url: session.url,
        expiresAt: new Date(session.expires_at * 1000),
      };
    },

    async getPayment(sessionId) {
      const session = await ask(
        stripe.checkout.sessions.retrieve(sessionId, {
          expand: ["payment_intent"],
        }),
      );
      const intent =
        typeof session.payment_intent === "string"
          ? null
          : session.payment_intent;
      const status = readStatus(session, intent);
      return {
        sessionId: session.id,
        paymentId: intent?.id ?? null,
        status,
        failureCode:
          status === "failed"
            ? (intent?.last_payment_error?.code ?? "payment_failed")
            : null,
      };
    },

    verifyWebhook(rawBody, signature) {
      if (!webhookSecret) throw new Error("STRIPE_WEBHOOK_SECRET is not set");
      try {
        const event = stripe.webhooks.constructEvent(
          rawBody,
          signature,
          webhookSecret,
        );
        return {
          id: event.id,
          type: event.type,
          payload: event,
          checkout: readCheckout(event),
        };
      } catch (error) {
        // The error holds the whole body, so it goes no further.
        if (error instanceof Stripe.errors.StripeSignatureVerificationError)
          return undefined;
        throw error;
      }
    },
  };
}
