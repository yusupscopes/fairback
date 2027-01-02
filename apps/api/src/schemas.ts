import { z } from "@hono/zod-openapi";
import { orders, payments, refundRequests, refunds } from "@workspace/db";
import { canBeSaved } from "@workspace/db/validation";
import { createSchemaFactory } from "drizzle-zod";

const { createInsertSchema } = createSchemaFactory({ zodInstance: z });

const text = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine(canBeSaved, "has characters that can't be saved");

const cents = z.int().openapi({ description: "Whole cents: 1050 is $10.50" });
const time = z.iso.datetime({ offset: true });

const FIRST_ORDER_TIME = Date.UTC(2000, 0);
const LAST_ORDER_TIME = Date.UTC(2100, 0);
/** Years far outside this range are typing mistakes, and some can't be saved. */
const orderTime = time.refine((value) => {
  const ms = Date.parse(value);
  return ms >= FIRST_ORDER_TIME && ms < LAST_ORDER_TIME;
}, "must be from the year 2000 up to 2099");

/** Return pages must be https. Development may also use localhost. */
function isReturnUrl(value: string) {
  if (!URL.canParse(value)) return false;
  const { protocol, hostname } = new URL(value);
  if (protocol === "https:") return true;
  return (
    protocol === "http:" &&
    hostname === "localhost" &&
    process.env.NODE_ENV !== "production"
  );
}
const returnUrl = text(2048).refine(isReturnUrl, "must be an https address");

// The rules start from the tables, and only the fields listed below can be sent. These are functions
// because drizzle-zod then keeps the column's own "may be null or left out".
const payment = createInsertSchema(payments, {
  amount: () => cents.positive(),
  orderId: () => text(255),
  customerId: () => text(255),
  description: () => text(500),
  successUrl: () => returnUrl,
  cancelUrl: () => returnUrl,
}).shape;
const order = createInsertSchema(orders, {
  id: () => text(255),
  customerId: () => text(255),
}).shape;
const refund = createInsertSchema(refunds, {
  paymentId: () => text(255),
  amount: () => cents.positive(),
  reason: () => text(500),
}).shape;
const refundRequest = createInsertSchema(refundRequests, {
  orderId: () => text(255),
  customerId: () => text(255),
  message: () => text(4000),
}).shape;

export const NewPaymentBody = z
  .strictObject({
    amount: payment.amount,
    currency: payment.currency,
    order_id: payment.orderId,
    customer_id: payment.customerId,
    description: payment.description,
    success_url: payment.successUrl,
    cancel_url: payment.cancelUrl,
    metadata: z.record(text(255), text(500)).default({}),
  })
  .openapi("NewPayment");

export const NewRefundBody = z
  .strictObject({
    payment_id: refund.paymentId,
    // Not nullable: only a missing amount may mean "everything".
    amount: refund.amount.optional().openapi({
      description:
        "Whole cents: 1050 is $10.50. Leave it out to refund everything that is left",
    }),
    reason: refund.reason,
  })
  .openapi("NewRefund");

export const NewRefundRequestBody = z
  .strictObject({
    order_id: refundRequest.orderId,
    customer_id: refundRequest.customerId,
    message: refundRequest.message.openapi({
      description: "What the customer wrote",
      example: "My mug arrived broken. Can I get my money back?",
    }),
  })
  .openapi("NewRefundRequest");

export const OrderBody = z
  .strictObject({
    customer_id: order.customerId,
    currency: order.currency,
    items: z
      .array(
        z.strictObject({
          sku: text(255),
          name: text(500),
          amount: cents.nonnegative(),
          final_sale: z.boolean().default(false),
        }),
      )
      .min(1)
      .max(200),
    shipping_fee: cents.nonnegative().default(0),
    shipped_at: orderTime.nullish(),
    delivered_at: orderTime.nullish(),
  })
  .openapi("NewOrder");

export const OrderParams = z.object({ id: order.id });

export const PaymentParams = z.object({ id: text(255) });

export const RefundParams = z.object({ id: text(255) });

export const RefundRequestParams = z.object({ id: text(255) });

export const PaymentResponse = z
  .object({
    id: z.string().openapi({ example: "pay_0f8c2d41b6a94e0c8d5b7f3a1e6c9d20" }),
    status: z.enum(payments.status.enumValues),
    provider: z.enum(payments.provider.enumValues),
    amount: cents,
    amount_refunded: cents,
    currency: z.enum(payments.currency.enumValues),
    order_id: z.string().nullable(),
    checkout_url: z
      .string()
      .nullable()
      .openapi({ description: "Send the customer here to pay" }),
    expires_at: time.nullable(),
    created_at: time,
  })
  .openapi("Payment");

export const RefundResponse = z
  .object({
    id: z.string().openapi({ example: "ref_5b1e7a90c3d24f68a1b0c9d8e7f60123" }),
    payment_id: z.string(),
    status: z.enum(refunds.status.enumValues).openapi({
      description:
        "`processing` until Stripe has finished it. `needs_review` means that a person has to check it",
    }),
    amount: cents,
    currency: z.string().openapi({ example: "USD" }),
    reason: z.string(),
    failure_code: z.string().nullable(),
    created_at: time,
  })
  .openapi("Refund");

export const RefundRequestResponse = z
  .object({
    id: z.string().openapi({ example: "rr_7d2f9b14e0a845c3b6f1a2d3c4e5f607" }),
    order_id: z.string(),
    customer_id: z.string(),
    status: z.enum(refundRequests.status.enumValues).openapi({
      description:
        "`queued` and `running` until the agent is done. `needs_human` means that a person has to decide",
    }),
    amount: cents
      .nullable()
      .openapi({ description: "What was approved, in whole cents" }),
    currency: z.string().nullable().openapi({ example: "USD" }),
    reason: z
      .string()
      .nullable()
      .openapi({ description: "Why, in words for the customer" }),
    refund_id: z.string().nullable(),
    created_at: time,
    decided_at: time.nullable(),
  })
  .openapi("RefundRequest");

export const PaymentListResponse = z
  .object({
    data: z.array(PaymentResponse),
    next_cursor: z
      .string()
      .nullable()
      .openapi({ description: "Send it as `cursor` to get the next page" }),
  })
  .openapi("PaymentList");

export const PaymentListQuery = z.object({
  status: z.enum(payments.status.enumValues).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: text(255).optional(),
});

export const OrderResponse = z
  .object({
    id: z.string(),
    customer_id: z.string(),
    currency: z.enum(orders.currency.enumValues),
    items: OrderBody.shape.items,
    shipping_fee: cents,
    shipped_at: time.nullable(),
    delivered_at: time.nullable(),
    created_at: time,
    updated_at: time,
  })
  .openapi("Order");

export const ErrorResponse = z
  .object({
    error: z.object({
      code: z.string().openapi({ example: "invalid_request" }),
      message: z.string(),
      request_id: z.string(),
    }),
  })
  .openapi("Error");

export const IdempotencyHeaders = z.object({
  "idempotency-key": z.string().min(1).max(255).openapi({
    description:
      "A new value for each new request, and the same value for each retry.",
    example: "order-1042-attempt-1",
  }),
});
