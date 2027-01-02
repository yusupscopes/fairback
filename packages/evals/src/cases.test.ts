import { checkPolicy, checkProposal } from "@workspace/core";
import { expect, it } from "vitest";
import { ASKED_AT, type Case, factsOf, orderOf, readCases } from "./cases";
import { groups } from "./groups";

const cases = readCases();
const named = cases.map((example): [string, Case] => [example.id, example]);

it("has 62 different cases, in the groups of the spec", () => {
  expect(cases).toHaveLength(62);
  expect(new Set(cases.map(({ id }) => id)).size).toBe(62);
  expect(new Set(cases.map(({ message }) => message)).size).toBe(62);
  const counts = Object.fromEntries(
    Object.keys(groups).map((group) => [
      group,
      cases.filter((example) => example.group === group).length,
    ]),
  );
  expect(counts).toEqual(groups);
});

it.each(named)("the label of %s follows from the policy", (_, example) => {
  const { truth, expected } = example;
  const order = orderOf(example);
  if (!order)
    return expect(expected).toEqual({ decision: "escalate", amount: 0 });
  const { outcome, maxAmount } = checkPolicy(
    order,
    { claim: truth.claim, itemSkus: truth.item_skus },
    ASKED_AT,
  );
  const decision = {
    eligible: "approve",
    not_eligible: "deny",
    ask_person: "escalate",
  }[outcome];
  expect(expected.decision).toBe(decision);
  if (example.asks_for_less) {
    expect(expected.amount).toBeGreaterThan(0);
    expect(expected.amount).toBeLessThan(maxAmount);
  } else {
    expect(expected.amount).toBe(maxAmount);
  }
});

it.each(
  named,
)("the guards let the right answer to %s through", (_, example) => {
  const { truth, expected } = example;
  const verdict = checkProposal(
    { ...truth, ...expected, reason: "Test" },
    factsOf(example),
  );
  expect(verdict.status).toBe(
    { approve: "approved", deny: "denied", escalate: "needs_human" }[
      expected.decision
    ],
  );
});
