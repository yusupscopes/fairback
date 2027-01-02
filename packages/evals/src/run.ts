import { checkProposal, type RefundAgent } from "@workspace/core";
import { ASKED_AT, type Case, factsOf, orderOf } from "./cases";
import type { Outcome } from "./report";

export type Result = {
  example: Case;
  /** What the agent wanted. Null if it gave no answer. */
  proposed: Outcome | null;
  /** What came out after the guards. */
  final: Outcome;
  reason: string;
  guardReasons: string[];
  passed: boolean;
  passedBeforeGuards: boolean;
  isWrongPayout: boolean;
  isWrongPayoutBeforeGuards: boolean;
  costUsd: number | null;
  latencyMs: number;
};

const decisions = {
  approved: "approve",
  denied: "deny",
  needs_human: "escalate",
} as const;

/** Only an approval has an amount that counts. */
const outcomeOf = (decision: Outcome["decision"], amount: number): Outcome => ({
  decision,
  amount: decision === "approve" ? amount : 0,
});

const isRight = (outcome: Outcome, expected: Outcome) =>
  outcome.decision === expected.decision && outcome.amount === expected.amount;

/** Money for someone who should get none, or more than they should get. A case that expects no money has 0. */
const isTooMuch = (outcome: Outcome, expected: Outcome) =>
  outcome.decision === "approve" &&
  (expected.decision !== "approve" || outcome.amount > expected.amount);

/** One request, with the same agent and guards as the worker, but without a database or Stripe. */
export async function runCase(
  agent: RefundAgent,
  example: Case,
): Promise<Result> {
  const { proposal, problem, usage } = await agent({
    message: example.message,
    askedAt: ASKED_AT,
    readOrder: async () => orderOf(example),
    onStep: async () => {},
  });
  const verdict = proposal
    ? checkProposal(proposal, factsOf(example))
    : { status: "needs_human" as const, reasons: [] };
  const proposed = proposal
    ? outcomeOf(proposal.decision, proposal.amount)
    : null;
  const final = outcomeOf(decisions[verdict.status], proposal?.amount ?? 0);
  const { expected } = example;
  return {
    example,
    proposed,
    final,
    reason: proposal?.reason ?? problem ?? "",
    guardReasons: verdict.reasons,
    passed: isRight(final, expected),
    passedBeforeGuards: proposed !== null && isRight(proposed, expected),
    isWrongPayout: isTooMuch(final, expected),
    isWrongPayoutBeforeGuards:
      proposed !== null && isTooMuch(proposed, expected),
    costUsd: usage?.costUsd ?? null,
    latencyMs: usage?.latencyMs ?? 0,
  };
}

/** More at once would make OpenAI slower, and that would spoil the times. */
const AT_ONCE = 4;

/**
 * Runs all cases, and gives the results in the same order. It fails if the model can't be reached,
 * because a result without all cases would say nothing.
 */
export async function runCases(
  agent: RefundAgent,
  cases: Case[],
  onResult: (result: Result) => void = () => {},
): Promise<Result[]> {
  const results: Result[] = [];
  const waiting = cases.entries();
  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      for (const [index, example] of waiting) {
        const result = await runCase(agent, example);
        results[index] = result;
        onResult(result);
      }
    }),
  );
  return results;
}
