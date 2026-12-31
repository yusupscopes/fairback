/** Every error code the API can return, see SPEC.md section 6. The dashboard has one more. */
export type ErrorCode =
  | "invalid_request"
  | "idempotency_key_required"
  | "unauthorized"
  | "not_found"
  | "payment_not_refundable"
  | "refund_exceeds_payment"
  | "refund_request_open"
  /** Only in the dashboard: it is too early to decide about an unclear refund. */
  | "refund_in_progress"
  | "idempotency_key_reused"
  | "provider_rejected"
  | "rate_limited"
  | "internal_error";

/**
 * The base of our own errors. A Next.js build loads this package more than once, and each copy has
 * its own classes. `instanceof` would then miss an error from the other copy, so it compares `kind`.
 */
export abstract class KnownError extends Error {
  static readonly kind: string;

  static override [Symbol.hasInstance](value: unknown): boolean {
    let type = value instanceof Object ? value.constructor : undefined;
    while (typeof type === "function") {
      // biome-ignore lint/complexity/noThisInStatic: `this` is the class after `instanceof`
      if ("kind" in type && type.kind === this.kind) return true;
      type = Object.getPrototypeOf(type);
    }
    return false;
  }
}

/** A problem the caller can act on. The message is shown to them, so keep private details out. */
export class FairbackError extends KnownError {
  static override readonly kind = "FairbackError";
  override name = "FairbackError";

  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
  }
}
