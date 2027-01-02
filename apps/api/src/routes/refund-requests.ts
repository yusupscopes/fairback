import { createRoute, OpenAPIHono } from "@hono/zod-openapi";
import {
  type Core,
  createRefundRequest,
  getRefundRequest,
  hashRequest,
  type RefundRequest,
} from "@workspace/core";
import type { ApiEnv } from "../env";
import { commonErrors, json, security, validationHook } from "../openapi";
import {
  ErrorResponse,
  IdempotencyHeaders,
  NewRefundRequestBody,
  RefundRequestParams,
  RefundRequestResponse,
} from "../schemas";

const tags = ["Refund requests"];

const postRefundRequest = createRoute({
  method: "post",
  path: "/v1/refund-requests",
  summary: "Send a customer's message to the refund agent",
  description:
    "Saves the message and answers right away. The agent reads it in the background, and a person decides when it isn't clear. Read the request again for the decision. A repeated request returns the same one as it is now, with the header `Idempotent-Replayed: true`.",
  tags,
  security,
  request: {
    headers: IdempotencyHeaders,
    body: { ...json(NewRefundRequestBody, "The request"), required: true },
  },
  responses: {
    202: json(RefundRequestResponse, "The request, which waits for the agent"),
    409: json(ErrorResponse, "This order already has an open request"),
    422: json(ErrorResponse, "The key was used for a different request"),
    ...commonErrors,
  },
});

const readRefundRequest = createRoute({
  method: "get",
  path: "/v1/refund-requests/{id}",
  summary: "Read the decision, the reason and the amount",
  tags,
  security,
  request: { params: RefundRequestParams },
  responses: {
    200: json(RefundRequestResponse, "The request"),
    404: json(ErrorResponse, "No such refund request"),
    ...commonErrors,
  },
});

const toJson = (request: RefundRequest) => ({
  id: request.id,
  order_id: request.orderId,
  customer_id: request.customerId,
  status: request.status,
  amount: request.amount,
  currency: request.currency,
  reason: request.decisionReason,
  refund_id: request.refundId,
  created_at: request.createdAt.toISOString(),
  decided_at: request.decidedAt?.toISOString() ?? null,
});

export const refundRequestRoutes = (core: Core) =>
  new OpenAPIHono<ApiEnv>({ defaultHook: validationHook })
    .openapi(postRefundRequest, async (c) => {
      const body = c.req.valid("json");
      const { request, replayed } = await createRefundRequest(core, {
        idempotency: {
          key: c.req.valid("header")["idempotency-key"],
          requestHash: hashRequest(
            c.req.method,
            c.req.path,
            await c.req.text(),
          ),
        },
        request: {
          orderId: body.order_id,
          customerId: body.customer_id,
          message: body.message,
        },
      });
      if (replayed) c.header("Idempotent-Replayed", "true");
      return c.json(toJson(request), 202);
    })
    .openapi(readRefundRequest, async (c) =>
      c.json(
        toJson(await getRefundRequest(core, c.req.valid("param").id)),
        200,
      ),
    );
