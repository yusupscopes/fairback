import type { payments } from "@workspace/db";
import type { PaymentStatus } from "../status";

type Payment = typeof payments.$inferSelect;
export type ProviderName = Payment["provider"];
export type Currency = Payment["currency"];

/** Every value must come from the saved payment, so that a repeated call is exactly the same. */
export type CheckoutInput = {
  paymentId: string;
  amount: number;
  currency: Currency;
  description: string | null;
  successUrl: string;
  cancelUrl: string;
  expiresAt: Date;
};

export type Checkout = { sessionId: string; url: string; expiresAt: Date };

export type ProviderPayment = {
  sessionId: string;
  /** The provider's own payment ID, once there is one. Refunds need it. */
  paymentId: string | null;
  status: Exclude<PaymentStatus, "created">;
  /** Why it failed. Only set for a failed payment. */
  failureCode: string | null;
};

/** A webhook with a correct signature. */
export type ProviderWebhook = {
  id: string;
  type: string;
  payload: unknown;
  /** Our payment ID and the checkout it is about. Nothing for events that Fairback doesn't use. */
  checkout?: { paymentId: string; sessionId: string };
};

/** Failures are always a `ProviderRejectedError` or a `ProviderUnclearError`. */
export type PaymentProvider = {
  name: ProviderName;
  /** Safe to repeat: the same payment always gives the same session. */
  createCheckout(input: CheckoutInput): Promise<Checkout>;
  getPayment(sessionId: string): Promise<ProviderPayment>;
  /** Returns nothing if the signature is missing, wrong or old. */
  verifyWebhook(
    rawBody: Uint8Array,
    signature: string,
  ): ProviderWebhook | undefined;
};

/** The provider said no. Calling again gives the same answer. */
export class ProviderRejectedError extends Error {
  override name = "ProviderRejectedError";

  constructor(readonly code: string) {
    super(`The provider refused the request (${code})`);
  }
}

/** A timeout, a server error, or "try again later". The provider may have done the work. */
export class ProviderUnclearError extends Error {
  override name = "ProviderUnclearError";

  constructor(readonly code: string) {
    super(`The provider gave no clear answer (${code})`);
  }
}

/**
 * The provider didn't accept our API key. That is our mistake and says nothing about the payment,
 * so it is tried again, but someone has to fix the key.
 */
export class ProviderSetupError extends ProviderUnclearError {
  override name = "ProviderSetupError";
}
