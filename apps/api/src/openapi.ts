import type { Hook } from "@hono/zod-openapi";
import type { ApiEnv } from "./env";
import { errorResponse } from "./errors";
import { ErrorResponse } from "./schemas";

export const json = <Schema>(schema: Schema, description: string) => ({
  description,
  content: { "application/json": { schema } },
});

/** The error answers that every /v1 route can give. */
export const commonErrors = {
  400: json(ErrorResponse, "The request isn't valid"),
  401: json(ErrorResponse, "The API key is missing, wrong or revoked"),
  429: json(ErrorResponse, "Too many requests. See the Retry-After header"),
  500: json(ErrorResponse, "Something went wrong on our side"),
};

export const security = [{ apiKey: [] }];

/** Answers a request that breaks its schema, naming the first wrong field. */
// biome-ignore lint/suspicious/noExplicitAny: the library's own type for a hook that fits every route
export const validationHook: Hook<any, ApiEnv, any, any> = (result, c) => {
  if (result.success) return;
  if (
    result.target === "header" &&
    c.req.header("idempotency-key") === undefined
  ) {
    return errorResponse(
      c,
      "idempotency_key_required",
      "Send an Idempotency-Key header, so that a retry can't create a second one.",
    );
  }
  const [issue] = result.error.issues;
  const field = issue?.path.join(".") || result.target;
  return errorResponse(c, "invalid_request", `${field}: ${issue?.message}`);
};
