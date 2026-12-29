import { createRoute, OpenAPIHono } from "@hono/zod-openapi";
import {
  type Core,
  createPayment,
  getPayment,
  hashRequest,
  listPayments,
  type Payment,
  throwIfNoCheckout,
} from "@workspace/core";
import type { ApiEnv } from "../env";
import { commonErrors, json, security, validationHook } from "../openapi";
import {
  ErrorResponse,
  IdempotencyHeaders,
  NewPaymentBody,
  PaymentListQuery,
  PaymentListResponse,
  PaymentParams,
  PaymentResponse,
} from "../schemas";

const tags = ["Payments"];

const postPayment = createRoute({
  method: "post",
  path: "/v1/payments",
  summary: "Create a payment",
  description:
    "Returns a checkout page for the customer. It works for 1 hour. A repeated request returns the same payment as it is now, or the same refusal, with the header `Idempotent-Replayed: true`.",
  tags,
  security,
  request: {
    headers: IdempotencyHeaders,
    body: { ...json(NewPaymentBody, "The payment"), required: true },
  },
  responses: {
    201: json(PaymentResponse, "The payment, with its checkout page"),
    202: json(
      PaymentResponse,
      "Saved, but the provider hasn't answered yet. Read the payment again for its checkout page",
    ),
    422: json(
      ErrorResponse,
      "The key was used for a different request, or the provider refused the payment",
    ),
    ...commonErrors,
  },
});

const readPayment = createRoute({
  method: "get",
  path: "/v1/payments/{id}",
  summary: "Read a payment",
  tags,
  security,
  request: { params: PaymentParams },
  responses: {
    200: json(PaymentResponse, "The payment"),
    404: json(ErrorResponse, "No such payment"),
    ...commonErrors,
  },
});

const readPayments = createRoute({
  method: "get",
  path: "/v1/payments",
  summary: "List payments",
  description: "Newest first.",
  tags,
  security,
  request: { query: PaymentListQuery },
  responses: {
    200: json(PaymentListResponse, "One page of payments"),
    ...commonErrors,
  },
});

const toJson = (payment: Payment) => ({
  id: payment.id,
  status: payment.status,
  provider: payment.provider,
  amount: payment.amount,
  amount_refunded: payment.amountRefunded,
  currency: payment.currency,
  order_id: payment.orderId,
  checkout_url: payment.checkoutUrl,
  expires_at: payment.expiresAt?.toISOString() ?? null,
  created_at: payment.createdAt.toISOString(),
});

export const paymentRoutes = (core: Core) =>
  new OpenAPIHono<ApiEnv>({ defaultHook: validationHook })
    .openapi(postPayment, async (c) => {
      const body = c.req.valid("json");
      const { payment, replayed } = await createPayment(
        { ...core, logger: c.get("logger") },
        {
          apiKeyId: c.get("apiKeyId"),
          idempotency: {
            key: c.req.valid("header")["idempotency-key"],
            requestHash: hashRequest(
              c.req.method,
              c.req.path,
              await c.req.text(),
            ),
          },
          payment: {
            amount: body.amount,
            currency: body.currency,
            orderId: body.order_id ?? null,
            customerId: body.customer_id ?? null,
            description: body.description ?? null,
            metadata: body.metadata,
            successUrl: body.success_url,
            cancelUrl: body.cancel_url,
          },
        },
      );
      if (replayed) c.header("Idempotent-Replayed", "true");
      throwIfNoCheckout(payment);
      return c.json(toJson(payment), payment.status === "created" ? 202 : 201);
    })
    .openapi(readPayment, async (c) =>
      c.json(toJson(await getPayment(core, c.req.valid("param").id)), 200),
    )
    .openapi(readPayments, async (c) => {
      const page = await listPayments(core, c.req.valid("query"));
      return c.json(
        { data: page.payments.map(toJson), next_cursor: page.nextCursor },
        200,
      );
    });
