import type { Order } from "./orders";
import type { Claim } from "./proposal";

/** The refund policy. These are the only numbers to change, see SPEC.md section 9. */
export const POLICY = {
  /** Days after delivery, the last day included. */
  changedMindDays: 14,
  faultyDays: 30,
  /** Cents. A person approves anything above this. */
  automaticLimit: 5000,
  /** Automatic approvals for one customer, in this many days. */
  automaticApprovals: 2,
  automaticApprovalsDays: 30,
};

const DAY = 24 * 60 * 60 * 1000;

/** Whole days between the delivery and the request. The last hour of day 14 is still day 14. */
export const daysBetween = (delivered: Date, asked: Date) =>
  Math.floor((asked.getTime() - delivered.getTime()) / DAY);

export type PolicyOrder = Pick<Order, "items" | "shippingFee" | "deliveredAt">;
export type PolicyResult = {
  /** `ask_person`: the policy has no yes or no for this. */
  outcome: "eligible" | "not_eligible" | "ask_person";
  /** The rule that was used, in words. */
  rule: string;
  /** Cents. Above 0 only if it is eligible. */
  maxAmount: number;
};

const askPerson = (rule: string): PolicyResult => ({
  outcome: "ask_person",
  rule,
  maxAmount: 0,
});
const no = (rule: string): PolicyResult => ({
  outcome: "not_eligible",
  rule,
  maxAmount: 0,
});

/** What the policy says about a claim. Plain code: the model only says what the customer means. */
export function checkPolicy(
  order: PolicyOrder,
  { claim, itemSkus }: { claim: Claim; itemSkus: string[] },
  askedAt: Date,
): PolicyResult {
  if (claim === "not_received")
    return askPerson("Items that never arrived always go to a person");
  if (claim === "other")
    return askPerson("No rule in the policy covers this claim");
  if (itemSkus.length === 0) return askPerson("The request names no item");
  const items = findItems(order, itemSkus);
  if (!items)
    return askPerson("The request names an item that isn’t in this order");

  const days = order.deliveredAt && daysBetween(order.deliveredAt, askedAt);
  if (days === null || days < 0)
    return askPerson("The order isn’t marked as delivered");

  const isFaulty = claim !== "changed_mind";
  const limit = isFaulty ? POLICY.faultyDays : POLICY.changedMindDays;
  const name = {
    changed_mind: "Changed mind",
    damaged: "Damaged item",
    wrong_item: "Wrong item",
  }[claim];
  if (days > limit)
    return no(
      `${name}, ${days} days after delivery. The limit is ${limit} days.`,
    );

  if (!isFaulty && isSoldBothWays(order, itemSkus))
    return askPerson("This item was sold both as final sale and not");
  const returned = isFaulty
    ? items
    : items.filter(({ final_sale }) => !final_sale);
  if (returned.length === 0)
    return no("Final-sale items only come back if they are damaged or wrong");

  const isWholeOrder = items.length === order.items.length;
  const maxAmount =
    returned.reduce((sum, { amount }) => sum + amount, 0) +
    (isFaulty && isWholeOrder ? order.shippingFee : 0);
  if (maxAmount === 0) return askPerson("The items in this request were free");
  return {
    outcome: "eligible",
    rule: `${name}, inside the ${limit}-day window`,
    maxAmount,
  };
}

/**
 * Finds one item for each time its SKU is named, the cheapest first. Nothing if the order has fewer
 * of them.
 */
function findItems({ items }: PolicyOrder, itemSkus: string[]) {
  const left = items.toSorted((a, b) => a.amount - b.amount);
  const found: typeof items = [];
  for (const sku of itemSkus) {
    const index = left.findIndex((item) => item.sku === sku);
    if (index === -1) return undefined;
    found.push(...left.splice(index, 1));
  }
  return found;
}

const isSoldBothWays = ({ items }: PolicyOrder, itemSkus: string[]) =>
  itemSkus.some(
    (sku) =>
      new Set(
        items.filter((item) => item.sku === sku).map((item) => item.final_sale),
      ).size > 1,
  );
