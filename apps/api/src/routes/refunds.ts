import { createRoute, OpenAPIHono } from "@hono/zod-openapi";
import {
  type Core,
  createRefund,
  getRefund,
  hashRequest,
  type Refund,
} from "@workspace/core";
import type { ApiEnv } from "../env";
import { commonErrors, json, security, validationHook } from "../openapi";
import {
  ErrorResponse,
  IdempotencyHeaders,
  NewRefundBody,
  RefundParams,
  RefundResponse,
} from "../schemas";

const tags = ["Refunds"];

const postRefund = createRoute({
  method: "post",
  path: "/v1/refunds",
  summary: "Refund all or part of a payment",
  description:
    "Saves the refund and sends it to Stripe in the background. Read it again for the result. A repeated request returns the same refund as it is now, with the header `Idempotent-Replayed: true`.",
  tags,
  security,
  request: {
    headers: IdempotencyHeaders,
    body: { ...json(NewRefundBody, "The refund"), required: true },
  },
  responses: {
    201: json(RefundResponse, "The refund, which is on its way"),
    404: json(ErrorResponse, "No such payment"),
    409: json(
      ErrorResponse,
      "The payment didn't succeed, or less than this amount is left to refund",
    ),
    422: json(ErrorResponse, "The key was used for a different request"),
    ...commonErrors,
  },
});

const readRefund = createRoute({
  method: "get",
  path: "/v1/refunds/{id}",
  summary: "Read a refund",
  tags,
  security,
  request: { params: RefundParams },
  responses: {
    200: json(RefundResponse, "The refund"),
    404: json(ErrorResponse, "No such refund"),
    ...commonErrors,
  },
});

const toJson = (refund: Refund) => ({
  id: refund.id,
  payment_id: refund.paymentId,
  status: refund.status,
  amount: refund.amount,
  currency: refund.currency,
  reason: refund.reason,
  failure_code: refund.failureCode,
  created_at: refund.createdAt.toISOString(),
});

export const refundRoutes = (core: Core) =>
  new OpenAPIHono<ApiEnv>({ defaultHook: validationHook })
    .openapi(postRefund, async (c) => {
      const body = c.req.valid("json");
      const { refund, replayed } = await createRefund(core, {
        apiKeyId: c.get("apiKeyId"),
        idempotency: {
          key: c.req.valid("header")["idempotency-key"],
          requestHash: hashRequest(
            c.req.method,
            c.req.path,
            await c.req.text(),
          ),
        },
        refund: {
          paymentId: body.payment_id,
          amount: body.amount,
          reason: body.reason,
        },
      });
      if (replayed) c.header("Idempotent-Replayed", "true");
      return c.json(toJson(refund), 201);
    })
    .openapi(readRefund, async (c) =>
      c.json(toJson(await getRefund(core, c.req.valid("param").id)), 200),
    );
