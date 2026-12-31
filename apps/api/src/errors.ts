import { type ErrorCode, FairbackError } from "@workspace/core";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import type { ApiEnv } from "./env";

const statusOf = {
  invalid_request: 400,
  idempotency_key_required: 400,
  unauthorized: 401,
  not_found: 404,
  payment_not_refundable: 409,
  refund_exceeds_payment: 409,
  refund_request_open: 409,
  refund_in_progress: 409,
  idempotency_key_reused: 422,
  provider_rejected: 422,
  rate_limited: 429,
  internal_error: 500,
} as const satisfies Record<ErrorCode, number>;

export function errorResponse(
  c: Context<ApiEnv>,
  code: ErrorCode,
  message: string,
) {
  const request_id = c.get("requestId");
  return c.json({ error: { code, message, request_id } }, statusOf[code]);
}

/** Turns anything thrown by a route into the error format. Unexpected errors keep their details. */
export function handleError(error: Error, c: Context<ApiEnv>) {
  if (error instanceof FairbackError) {
    return errorResponse(c, error.code, error.message);
  }
  // Hono throws these itself, for example for broken JSON.
  if (error instanceof HTTPException && error.status < 500) {
    return errorResponse(c, "invalid_request", error.message);
  }
  c.get("logger").error({ err: error }, "Request failed");
  return errorResponse(
    c,
    "internal_error",
    "Something went wrong on our side. Try again with the same Idempotency-Key.",
  );
}
