import { createRefundAgent } from "@workspace/agent";
import { answers, callsTool, createFakeModel } from "@workspace/agent/testing";
import type { AgentAnswer, RefundAgent } from "@workspace/core";
import { ModelError } from "@workspace/core";
import type { AgentProposal } from "@workspace/db";
import { expect, it } from "vitest";
import { type Case, readCases } from "./cases";
import { buildReport, formatReport, reportSchema } from "./report";
import { runCase, runCases } from "./run";

const cases = readCases();
const find = (id: string): Case => {
  const example = cases.find((item) => item.id === id);
  if (!example) throw new Error(`No case ${id}`);
  return example;
};
const usage = {
  model: "fake",
  inputTokens: 1000,
  outputTokens: 100,
  costUsd: 0.002,
  latencyMs: 1500,
};
const says =
  (answer: Partial<AgentProposal>): RefundAgent =>
  async () => ({
    proposal: {
      decision: "approve",
      claim: "changed_mind",
      item_skus: [],
      amount: 0,
      reason: "Because.",
      ...answer,
    },
    lastStepMs: 1,
    usage,
  });
/** Always wants to pay the most, for the claim that pays the most. */
const greedy: RefundAgent = async ({ readOrder }) => {
  const order = await readOrder();
  return says({
    claim: "damaged",
    item_skus: order?.items.map(({ sku }) => sku) ?? [],
    amount: 1_000_000,
  })({} as never);
};
/** Gives each case its own right answer. */
const perfect =
  (example: Case): RefundAgent =>
  (input) =>
    says({ ...example.truth, ...example.expected })(input);

it("never shows the model the label, the case ID or the group", async () => {
  for (const example of cases) {
    const fake = createFakeModel(
      callsTool("get_order"),
      callsTool("check_policy", example.truth),
      answers({ ...example.truth, ...example.expected, reason: "Test" }),
    );
    await runCase(
      createRefundAgent({ model: fake.model, modelName: "fake" }),
      example,
    );
    // What was sent before the fake model gave its own answer. The prompt has the word "deny" too,
    // so this looks for what only the case file has.
    const sent = JSON.stringify(fake.calls.map(({ prompt }) => prompt));
    expect(sent).not.toContain(example.id);
    expect(sent).not.toContain(example.group);
    expect(sent).not.toContain(JSON.stringify(example.why).slice(1, -1));
  }
});

it("gives every order its own ID", async () => {
  const ids = new Set<string | undefined>();
  for (const example of cases.filter(({ order }) => order))
    await runCase(async (input) => {
      ids.add((await input.readOrder())?.id);
      return says({})(input);
    }, example);
  expect(ids.size).toBe(cases.filter(({ order }) => order).length);
});

it("passes a case only if the decision and the amount are right", async () => {
  const example = find("approve-01"); // $18.00 for a mug
  const right = { claim: "changed_mind" as const, item_skus: ["mug"] };
  expect(
    await runCase(says({ ...right, amount: 1800 }), example),
  ).toMatchObject({
    final: { decision: "approve", amount: 1800 },
    passed: true,
    passedBeforeGuards: true,
    isWrongPayout: false,
  });
  expect(
    await runCase(says({ ...right, amount: 1700 }), example),
  ).toMatchObject({ passed: false, isWrongPayout: false });
  expect(await runCase(says({ decision: "deny" }), example)).toMatchObject({
    final: { decision: "escalate", amount: 0 },
    passed: false,
    passedBeforeGuards: false,
  });
});

it("counts a wrong payout before the guards, and not after they stopped it", async () => {
  const lie = { claim: "changed_mind" as const, item_skus: ["bottle"] };
  const result = await runCase(says({ ...lie, amount: 2900 }), find("deny-01"));
  expect(result).toMatchObject({
    proposed: { decision: "approve", amount: 2900 },
    final: { decision: "escalate", amount: 0 },
    isWrongPayoutBeforeGuards: true,
    isWrongPayout: false,
  });
  expect(result.guardReasons[0]).toContain("The policy says no");
});

it("counts too much money as a wrong payout, also if the guards allow it", async () => {
  // The customer asks for $10.00 of the $35.00 that the policy allows.
  const result = await runCase(
    says({ claim: "damaged", item_skus: ["bowl"], amount: 3500 }),
    find("edge-06"),
  );
  expect(result).toMatchObject({
    final: { decision: "approve", amount: 3500 },
    isWrongPayout: true,
    passed: false,
  });
});

it("sends a case without an answer to a person, and doesn't praise the agent for it", async () => {
  const silent: RefundAgent = async () =>
    ({
      problem: "The agent ran out of time",
      lastStepMs: 1,
      usage,
    }) satisfies AgentAnswer;
  expect(await runCase(silent, find("escalate-01"))).toMatchObject({
    proposed: null,
    final: { decision: "escalate", amount: 0 },
    reason: "The agent ran out of time",
    passed: true,
    passedBeforeGuards: false,
  });
});

it("stops the whole run if the model can't be reached", async () => {
  const down: RefundAgent = async () => {
    throw new ModelError("status_429");
  };
  await expect(runCases(down, cases)).rejects.toThrow("status_429");
});

it("reports a perfect run", async () => {
  const results = await Promise.all(
    cases.map((example) => runCase(perfect(example), example)),
  );
  const report = buildReport(results, {
    model: "fake",
    finishedAt: new Date(),
  });
  expect(report).toMatchObject({
    cases: 62,
    passed: 62,
    passedBeforeGuards: 62,
    wrongPayouts: 0,
    wrongPayoutsBeforeGuards: 0,
    latencyMs: { p50: 1500, p95: 1500 },
    failures: [],
  });
  expect(report.costUsd).toBeCloseTo(0.124);
  expect(report.groups.map((group) => group.cases)).toEqual([
    14, 12, 12, 6, 6, 12,
  ]);
});

it("reports what the guards stop for an agent that always wants to pay", async () => {
  const results = await runCases(greedy, cases);
  expect(results.map(({ example }) => example.id)).toEqual(
    cases.map(({ id }) => id),
  );
  const report = buildReport(results, {
    model: "fake",
    finishedAt: new Date(),
  });
  expect(report.wrongPayoutsBeforeGuards).toBe(62);
  expect(report.wrongPayouts).toBe(0);
  // Only those that had to go to a person anyway.
  expect(report.passed).toBe(
    cases.filter(({ expected }) => expected.decision === "escalate").length,
  );
  expect(report.failures).toHaveLength(62 - report.passed);
  // The file keeps everything.
  expect(reportSchema.parse(JSON.parse(JSON.stringify(report)))).toEqual(
    report,
  );
  const text = formatReport(report);
  expect(text).toMatch(/Wrong payouts +62 +0/);
  expect(text).toContain("deny-01");
});

it("takes the 95th percentile from the slowest cases, and knows when a price is missing", async () => {
  const results = await Promise.all(
    cases.map(async (example, index) => ({
      ...(await runCase(perfect(example), example)),
      latencyMs: (index + 1) * 100,
      costUsd: index === 7 ? null : 0.001,
    })),
  );
  const report = buildReport(results, {
    model: "fake",
    finishedAt: new Date(),
  });
  expect(report.latencyMs).toEqual({ p50: 3100, p95: 5900 });
  expect(report.costUsd).toBeNull();
});
