import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  unique,
} from "drizzle-orm/pg-core";
import { cents, createdAt, timestamptz, updatedAt } from "./columns";
import { refundRequests } from "./refund-requests";

export type OrderItem = {
  sku: string;
  name: string;
  amount: number;
  final_sale: boolean;
};

export const orders = pgTable(
  "orders",
  {
    /** The caller's own order ID. */
    id: text("id").primaryKey(),
    customerId: text("customer_id").notNull(),
    currency: text("currency", { enum: ["USD"] }).notNull(),
    items: jsonb("items").$type<OrderItem[]>().notNull(),
    shippingFee: cents("shipping_fee").notNull().default(0),
    shippedAt: timestamptz("shipped_at"),
    deliveredAt: timestamptz("delivered_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("orders_currency_check", sql`${t.currency} IN ('USD')`),
    check("orders_shipping_fee_check", sql`${t.shippingFee} >= 0`),
  ],
);

export const payments = pgTable(
  "payments",
  {
    id: text("id").primaryKey(),
    provider: text("provider", { enum: ["stripe", "fake"] }).notNull(),
    status: text("status", {
      enum: ["created", "pending", "succeeded", "failed", "expired"],
    })
      .notNull()
      .default("created"),
    amount: cents("amount").notNull(),
    currency: text("currency", { enum: ["USD"] }).notNull(),
    amountRefundReserved: cents("amount_refund_reserved").notNull().default(0),
    orderId: text("order_id").references(() => orders.id),
    customerId: text("customer_id"),
    description: text("description"),
    metadata: jsonb("metadata")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    successUrl: text("success_url").notNull(),
    cancelUrl: text("cancel_url").notNull(),
    checkoutUrl: text("checkout_url"),
    /** Stripe's cs_… */
    providerSessionId: text("provider_session_id"),
    /** Stripe's pi_…, needed for refunds. */
    providerPaymentId: text("provider_payment_id"),
    failureCode: text("failure_code"),
    expiresAt: timestamptz("expires_at"),
    succeededAt: timestamptz("succeeded_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique().on(t.provider, t.providerSessionId),
    check("payments_provider_check", sql`${t.provider} IN ('stripe', 'fake')`),
    check(
      "payments_status_check",
      sql`${t.status} IN ('created', 'pending', 'succeeded', 'failed', 'expired')`,
    ),
    check("payments_amount_check", sql`${t.amount} > 0`),
    check("payments_currency_check", sql`${t.currency} IN ('USD')`),
    check(
      "refund_within_amount",
      sql`${t.amountRefundReserved} BETWEEN 0 AND ${t.amount}`,
    ),
    index("payments_open_idx")
      .on(t.createdAt)
      .where(sql`${t.status} IN ('created', 'pending')`),
    // Drizzle writes DESC NULLS LAST by default, which "ORDER BY created_at DESC" can't use.
    index("payments_list_idx").on(
      t.createdAt.desc().nullsFirst(),
      t.id.desc().nullsFirst(),
    ),
    index("payments_order_idx").on(t.orderId),
  ],
);

export const refunds = pgTable(
  "refunds",
  {
    id: text("id").primaryKey(),
    paymentId: text("payment_id")
      .notNull()
      .references(() => payments.id),
    refundRequestId: text("refund_request_id")
      .unique()
      .references(() => refundRequests.id),
    status: text("status", {
      enum: ["pending", "processing", "succeeded", "failed", "needs_review"],
    })
      .notNull()
      .default("pending"),
    amount: cents("amount").notNull(),
    currency: text("currency").notNull(),
    reason: text("reason").notNull(),
    /** 'agent', an API key ID or a user ID. */
    createdBy: text("created_by").notNull(),
    providerRefundId: text("provider_refund_id"),
    /** Goes up when a person presses Retry. */
    attempt: integer("attempt").notNull().default(1),
    /** Set just before calling the provider. */
    callStartedAt: timestamptz("call_started_at"),
    failureCode: text("failure_code"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      "refunds_status_check",
      sql`${t.status} IN ('pending', 'processing', 'succeeded', 'failed', 'needs_review')`,
    ),
    check("refunds_amount_check", sql`${t.amount} > 0`),
    index("refunds_payment_idx").on(t.paymentId),
    index("refunds_open_idx")
      .on(t.createdAt)
      .where(sql`${t.status} IN ('pending', 'processing', 'needs_review')`),
  ],
);

/** Append only. Never update or delete a row. */
export const timelineEvents = pgTable(
  "timeline_events",
  {
    id: bigint("id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    paymentId: text("payment_id")
      .notNull()
      .references(() => payments.id),
    refundId: text("refund_id").references(() => refunds.id),
    /** For example payment.succeeded. */
    type: text("type").notNull(),
    /** api, webhook, reconcile, agent or a user ID. */
    actor: text("actor").notNull(),
    data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [index("timeline_payment_idx").on(t.paymentId, t.id)],
);
