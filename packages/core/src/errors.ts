/** Every error code the API can return. See SPEC.md section 6. */
export type ErrorCode =
  | "invalid_request"
  | "idempotency_key_required"
  | "unauthorized"
  | "not_found"
  | "payment_not_refundable"
  | "refund_exceeds_payment"
  | "refund_request_open"
  | "idempotency_key_reused"
  | "provider_rejected"
  | "rate_limited"
  | "internal_error";

/** A problem the caller can act on. The message is shown to them, so keep private details out. */
export class FairbackError extends Error {
  override name = "FairbackError";

  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
  }
}
