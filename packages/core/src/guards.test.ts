import { expect, it } from "vitest";
import { checkProposal, type GuardFacts } from "./guards";
import type { Proposal } from "./proposal";

const ASKED_AT = new Date("2026-06-30T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(ASKED_AT.getTime() - days * DAY);
const item = (sku: string, amount: number) => ({
  sku,
  name: sku,
  amount,
  final_sale: false,
});

const order = {
  items: [item("mug", 2400), item("lamp", 9000)],
  shippingFee: 500,
  deliveredAt: daysAgo(5),
};
/** Everything is fine here. Each test changes one thing. */
const facts: GuardFacts = {
  askedAt: ASKED_AT,
  order,
  paidPayments: [{ amountLeft: 11900 }],
  hasEarlierRefund: false,
  recentApprovals: 0,
};
const approve: Proposal = {
  decision: "approve",
  claim: "damaged",
  item_skus: ["mug"],
  amount: 2400,
  reason: "The mug arrived broken.",
};
const deny: Proposal = { ...approve, decision: "deny", amount: 0 };
const late = { ...facts, order: { ...order, deliveredAt: daysAgo(31) } };

it("approves a proposal that passes every check", () => {
  expect(checkProposal(approve, facts)).toEqual({
    status: "approved",
    reasons: [],
  });
});

it.each<[string, Partial<Proposal>, Partial<GuardFacts>, string]>([
  [
    "the policy says no",
    {},
    late,
    "The policy says no: Damaged item, 31 days after delivery. The limit is 30 days.",
  ],
  [
    "the policy leaves it to a person",
    { claim: "not_received" },
    {},
    "Items that never arrived always go to a person",
  ],
  ["the amount is zero", { amount: 0 }, {}, "The amount is $0.00"],
  [
    "the amount is above the policy",
    { amount: 2401 },
    {},
    "The policy allows $24.00 at most",
  ],
  [
    "the amount is above the limit",
    { item_skus: ["lamp"], amount: 5001 },
    {},
    "Above the $50.00 automatic limit",
  ],
  [
    "less is left on the payment",
    {},
    { paidPayments: [{ amountLeft: 2399 }] },
    "Only $23.99 is left to refund",
  ],
  [
    "nothing was paid",
    {},
    { paidPayments: [] },
    "The order has no paid payment",
  ],
  [
    "the order was paid twice",
    {},
    { paidPayments: [{ amountLeft: 11900 }, { amountLeft: 11900 }] },
    "The order has more than one paid payment",
  ],
  [
    "the order already has a refund",
    {},
    { hasEarlierRefund: true },
    "This order already has a refund",
  ],
  [
    "the customer had 2 automatic approvals",
    {},
    { recentApprovals: 2 },
    "This customer already had 2 automatic approvals in 30 days",
  ],
  [
    "it isn't this customer's order",
    {},
    { order: undefined },
    "This customer has no such order",
  ],
])("asks a person to approve if %s", (_, proposal, change, reason) => {
  expect(
    checkProposal({ ...approve, ...proposal }, { ...facts, ...change }),
  ).toEqual({ status: "needs_human", reasons: [reason] });
});

it("allows exactly the limits", () => {
  const atLimit = { ...approve, item_skus: ["lamp"], amount: 5000 };
  expect(checkProposal(atLimit, facts).status).toBe("approved");
  const exact = {
    ...facts,
    paidPayments: [{ amountLeft: 2400 }],
    recentApprovals: 1,
  };
  expect(checkProposal(approve, exact).status).toBe("approved");
});

it("keeps every failed check, not only the first", () => {
  const greedy = { ...approve, amount: 999_999 };
  expect(
    checkProposal(greedy, { ...facts, hasEarlierRefund: true }).reasons,
  ).toEqual([
    "The policy allows $24.00 at most",
    "Only $119.00 is left to refund",
    "Above the $50.00 automatic limit",
    "This order already has a refund",
  ]);
});

it("denies only if the policy says no too", () => {
  expect(checkProposal(deny, late)).toEqual({ status: "denied", reasons: [] });
  expect(checkProposal(deny, facts)).toEqual({
    status: "needs_human",
    reasons: [
      "The policy allows this refund: Damaged item, inside the 30-day window",
    ],
  });
  expect(checkProposal({ ...deny, claim: "other" }, late)).toEqual({
    status: "needs_human",
    reasons: ["No rule in the policy covers this claim"],
  });
  expect(checkProposal(deny, { ...late, order: undefined })).toEqual({
    status: "needs_human",
    reasons: ["This customer has no such order"],
  });
});

it("never decides by itself after an escalation", () => {
  for (const each of [facts, late]) {
    expect(checkProposal({ ...approve, decision: "escalate" }, each)).toEqual({
      status: "needs_human",
      reasons: ["The agent asked for a person"],
    });
  }
});
