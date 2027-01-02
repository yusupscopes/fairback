import { formatDollars } from "./money";
import { checkPolicy, POLICY, type PolicyOrder } from "./policy";
import type { Proposal } from "./proposal";

/** What the guards need to know. All of it comes from our database, never from the model. */
export type GuardFacts = {
  /** When the customer asked. Waiting for the agent never costs them a day. */
  askedAt: Date;
  /** Nothing if the order doesn't exist, or belongs to another customer. */
  order: PolicyOrder | undefined;
  /** The succeeded payments of this order, with what isn't refunded or reserved yet. */
  paidPayments: { amountLeft: number }[];
  /** The order has a refund that didn't fail. Nothing says which item it was for. */
  hasEarlierRefund: boolean;
  /** How many requests of this customer the agent approved lately. */
  recentApprovals: number;
};

export type Verdict = {
  status: "approved" | "denied" | "needs_human";
  /** Every check that failed, for the person who decides. */
  reasons: string[];
};

/**
 * Turns the model's proposal into a decision. It trusts nothing in the proposal, so the result is
 * right even if the customer's message has fooled the model completely.
 */
export function checkProposal(proposal: Proposal, facts: GuardFacts): Verdict {
  const reasons = findProblems(proposal, facts);
  if (reasons.length > 0) return { status: "needs_human", reasons };
  return {
    status: proposal.decision === "approve" ? "approved" : "denied",
    reasons,
  };
}

function findProblems(proposal: Proposal, facts: GuardFacts): string[] {
  if (proposal.decision === "escalate") return ["The agent asked for a person"];
  if (!facts.order) return ["This customer has no such order"];
  const { claim, item_skus: itemSkus } = proposal;
  const policy = checkPolicy(facts.order, { claim, itemSkus }, facts.askedAt);

  if (proposal.decision === "deny") {
    if (policy.outcome === "not_eligible") return [];
    if (policy.outcome === "ask_person") return [policy.rule];
    return [`The policy allows this refund: ${policy.rule}`];
  }

  const { amount } = proposal;
  const { paidPayments, hasEarlierRefund, recentApprovals } = facts;
  const problems: string[] = [];
  if (policy.outcome === "ask_person") problems.push(policy.rule);
  if (policy.outcome === "not_eligible")
    problems.push(`The policy says no: ${policy.rule}`);
  if (amount <= 0) problems.push(`The amount is ${formatDollars(0)}`);
  if (policy.outcome === "eligible" && amount > policy.maxAmount)
    problems.push(
      `The policy allows ${formatDollars(policy.maxAmount)} at most`,
    );

  const [payment, another] = paidPayments;
  if (!payment) problems.push("The order has no paid payment");
  else if (another) problems.push("The order has more than one paid payment");
  else if (amount > payment.amountLeft)
    problems.push(
      `Only ${formatDollars(payment.amountLeft)} is left to refund`,
    );

  if (amount > POLICY.automaticLimit)
    problems.push(
      `Above the ${formatDollars(POLICY.automaticLimit)} automatic limit`,
    );
  if (hasEarlierRefund) problems.push("This order already has a refund");
  if (recentApprovals >= POLICY.automaticApprovals)
    problems.push(
      `This customer already had ${POLICY.automaticApprovals} automatic approvals in ${POLICY.automaticApprovalsDays} days`,
    );
  return problems;
}
