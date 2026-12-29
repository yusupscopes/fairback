import { createRoute, OpenAPIHono } from "@hono/zod-openapi";
import { type Core, type Order, saveOrder } from "@workspace/core";
import type { ApiEnv } from "../env";
import { commonErrors, json, security, validationHook } from "../openapi";
import { OrderBody, OrderParams, OrderResponse } from "../schemas";

const putOrder = createRoute({
  method: "put",
  path: "/v1/orders/{id}",
  summary: "Create or replace an order",
  description:
    "The facts that the refund policy needs. Fields you leave out are cleared.",
  tags: ["Orders"],
  security,
  request: {
    params: OrderParams,
    body: { ...json(OrderBody, "The order"), required: true },
  },
  responses: {
    200: json(OrderResponse, "The order was replaced"),
    201: json(OrderResponse, "The order was created"),
    ...commonErrors,
  },
});

const toJson = (order: Order) => ({
  id: order.id,
  customer_id: order.customerId,
  currency: order.currency,
  items: order.items,
  shipping_fee: order.shippingFee,
  shipped_at: order.shippedAt?.toISOString() ?? null,
  delivered_at: order.deliveredAt?.toISOString() ?? null,
  created_at: order.createdAt.toISOString(),
  updated_at: order.updatedAt.toISOString(),
});

const toDate = (value: string | null | undefined) =>
  value ? new Date(value) : null;

export const orderRoutes = (core: Core) =>
  new OpenAPIHono<ApiEnv>({ defaultHook: validationHook }).openapi(
    putOrder,
    async (c) => {
      const body = c.req.valid("json");
      const { order, created } = await saveOrder(core, {
        id: c.req.valid("param").id,
        customerId: body.customer_id,
        currency: body.currency,
        items: body.items,
        shippingFee: body.shipping_fee,
        shippedAt: toDate(body.shipped_at),
        deliveredAt: toDate(body.delivered_at),
      });
      return c.json(toJson(order), created ? 201 : 200);
    },
  );
