import {
  type AgentInput,
  checkPolicy,
  claims,
  daysBetween,
  type Order,
} from "@workspace/core";
import { canBeSaved } from "@workspace/db/validation";
import { tool } from "ai";
import { z } from "zod";

const text = z.string().refine(canBeSaved);
const NOT_FOUND = { found: false };

/**
 * All that the model can do. No tool moves money, and none takes an order or a customer: those come
 * from the request, so a message that names another order can't open it.
 */
export function createTools({
  readOrder,
  askedAt,
}: Pick<AgentInput, "readOrder" | "askedAt">) {
  /** Tries once more after a failure. The model only hears our own words about it. */
  async function getOrder(): Promise<Order | undefined> {
    try {
      return await readOrder().catch(readOrder);
    } catch {
      throw new Error(ORDER_FAILED);
    }
  }

  return {
    get_order: tool({
      description:
        "Reads the order that this request is about. Amounts are whole cents in USD.",
      inputSchema: z.object({}),
      execute: async () => {
        const order = await getOrder();
        return order ? factsOf(order, askedAt) : NOT_FOUND;
      },
    }),
    check_policy: tool({
      description:
        "Says what the refund policy allows for a claim about some items of this order: eligible, not_eligible or ask_person, the rule, and the highest amount in cents.",
      inputSchema: z.object({
        claim: z.enum(claims),
        item_skus: z
          .array(text)
          .describe("SKUs from get_order, once for each unit"),
      }),
      execute: async ({ claim, item_skus: itemSkus }) => {
        const order = await getOrder();
        if (!order) return NOT_FOUND;
        const { outcome, rule, maxAmount } = checkPolicy(
          order,
          { claim, itemSkus },
          askedAt,
        );
        return { outcome, rule, max_amount_cents: maxAmount };
      },
    }),
    escalate_to_human: tool({
      description: "Leaves the decision to a person, and ends your work.",
      inputSchema: z.object({
        reason: text
          .max(500)
          .describe("One or two short sentences, for the customer"),
      }),
      execute: async () => ({ done: true }),
    }),
  };
}
export const ORDER_FAILED = "The order can’t be read right now.";
export type Tools = ReturnType<typeof createTools>;

/** Items, amounts and dates only. The model never needs to know who the customer is. */
const factsOf = (order: Order, askedAt: Date) => ({
  order_id: order.id,
  currency: order.currency,
  items: order.items.map(({ sku, name, amount, final_sale }) => ({
    sku,
    name,
    amount_cents: amount,
    final_sale,
  })),
  shipping_fee_cents: order.shippingFee,
  shipped_at: order.shippedAt?.toISOString() ?? null,
  delivered_at: order.deliveredAt?.toISOString() ?? null,
  requested_at: askedAt.toISOString(),
  days_since_delivery:
    order.deliveredAt && daysBetween(order.deliveredAt, askedAt),
});
