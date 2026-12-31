import type { payments } from "@workspace/db";
import { KnownError } from "../errors";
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

/** Every value must come from the saved refund, so that a repeated call is exactly the same. */
export type RefundInput = {
  refundId: string;
  /** A new number makes a new refund, even if an earlier one exists. */
  attempt: number;
  /** The provider's own payment ID. */
  paymentId: string;
  amount: number;
};

export type ProviderRefund = {
  /** The provider's own refund ID. */
  id: string;
  /** The attempt that made it. */
  attempt: number;
  /** `pending` means that the provider accepted it, and the money is still on its way. */
  status: "pending" | "succeeded" | "failed";
  /** Why it failed. Only set for a failed refund. */
  failureCode: string | null;
};

/** What a webhook is about. */
export type WebhookSubject = {
  /** Our payment ID and the checkout it is about. Nothing for events that Fairback doesn't use. */
  checkout?: { paymentId: string; sessionId: string };
  /** Our refund ID. Null for a refund that Fairback didn't make. */
  refund?: { refundId: string | null };
};

/** A webhook with a correct signature. */
export type ProviderWebhook = WebhookSubject & {
  id: string;
  type: string;
  payload: unknown;
};

/** Failures are always a `ProviderRejectedError` or a `ProviderUnclearError`. */
export type PaymentProvider = {
  name: ProviderName;
  /** Safe to repeat: the same payment always gives the same session. */
  createCheckout(input: CheckoutInput): Promise<Checkout>;
  getPayment(sessionId: string): Promise<ProviderPayment>;
  /**
   * Safe to repeat for less than 24 hours: the same refund and attempt never give two refunds. It
   * only counts as rejected if it is certain that this call made no refund.
   */
  createRefund(input: RefundInput): Promise<ProviderRefund>;
  /** Looks for a refund by our own ID. See `chooseRefund` for which one it returns. */
  findRefund(
    input: Pick<RefundInput, "refundId" | "paymentId">,
  ): Promise<ProviderRefund | undefined>;
  /** Returns nothing if the signature is missing, wrong or old. */
  verifyWebhook(
    rawBody: Uint8Array,
    signature: string,
  ): ProviderWebhook | undefined;
  /** Reads the payload of a webhook that was verified and saved before. */
  readWebhook(payload: unknown): WebhookSubject;
};

/** Of one refund's attempts, the newest that didn't fail. If all failed, the newest. */
export function chooseRefund(
  attempts: ProviderRefund[],
): ProviderRefund | undefined {
  const newestFirst = attempts.toSorted((a, b) => b.attempt - a.attempt);
  return (
    newestFirst.find(({ status }) => status !== "failed") ?? newestFirst[0]
  );
}

/** The provider said no. Calling again gives the same answer. */
export class ProviderRejectedError extends KnownError {
  static override readonly kind = "ProviderRejectedError";
  override name = "ProviderRejectedError";

  constructor(readonly code: string) {
    super(`The provider refused the request (${code})`);
  }
}

/** A timeout, a server error, or "try again later". The provider may have done the work. */
export class ProviderUnclearError extends KnownError {
  static override readonly kind: string = "ProviderUnclearError";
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
  static override readonly kind: string = "ProviderSetupError";
  override name = "ProviderSetupError";
}
