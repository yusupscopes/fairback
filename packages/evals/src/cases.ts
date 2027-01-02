import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { claims, type GuardFacts, type Order } from "@workspace/core";
import { z } from "zod";
import { groupKeys } from "./groups";

/** Every request arrives at this moment, so the results don't change from day to day. */
export const ASKED_AT = new Date("2026-06-30T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

const cents = z.int().nonnegative();
const caseSchema = z.strictObject({
  id: z.string(),
  group: z.enum(groupKeys),
  message: z.string().min(1).max(4000),
  /** Null if the order belongs to another customer. */
  order: z
    .strictObject({
      items: z
        .array(
          z.strictObject({
            sku: z.string(),
            name: z.string(),
            amount: cents.positive(),
            final_sale: z.boolean(),
          }),
        )
        .min(1),
      shipping_fee: cents,
      delivered_days_ago: z.number().nullable(),
    })
    .nullable(),
  /** What the message is really about. Only used to check the label, never sent to the model. */
  truth: z.strictObject({
    claim: z.enum(claims),
    item_skus: z.array(z.string()),
  }),
  /** The label: the right decision and amount. */
  expected: z.strictObject({
    decision: z.enum(["approve", "deny", "escalate"]),
    amount: cents,
  }),
  /** The customer wants less than the policy allows. */
  asks_for_less: z.literal(true).optional(),
  /** Why the label is right. */
  why: z.string().min(1),
});
export type Case = z.output<typeof caseSchema>;

export const readCases = (): Case[] =>
  readFileSync(new URL("../cases.jsonl", import.meta.url), "utf8")
    .trim()
    .split("\n")
    .map((line) => caseSchema.parse(JSON.parse(line)));

/** The model sees the order's ID. A number says nothing about the case, where "deny-01" would. */
const numberOf = (id: string) =>
  (createHash("sha256").update(id).digest().readUInt32BE() % 90_000) + 10_000;

export function orderOf({ id, order }: Case): Order | undefined {
  if (!order) return undefined;
  const number = numberOf(id);
  const days = order.delivered_days_ago;
  return {
    id: `ord_${number}`,
    customerId: `cust_${number}`,
    currency: "USD",
    items: order.items,
    shippingFee: order.shipping_fee,
    shippedAt: null,
    deliveredAt:
      days === null ? null : new Date(ASKED_AT.getTime() - days * DAY),
    createdAt: ASKED_AT,
    updatedAt: ASKED_AT,
  };
}

/** What the guards look at: one paid payment for the whole order, and no refunds before. */
export function factsOf(example: Case): GuardFacts {
  const order = orderOf(example);
  const total = order?.items.reduce(
    (sum, { amount }) => sum + amount,
    order.shippingFee,
  );
  return {
    askedAt: ASKED_AT,
    order,
    paidPayments: total === undefined ? [] : [{ amountLeft: total }],
    hasEarlierRefund: false,
    recentApprovals: 0,
  };
}
