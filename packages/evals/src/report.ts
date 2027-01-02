import { formatDollars } from "@workspace/core/money";
import { z } from "zod";
import { groupKeys, groupNames } from "./groups";
import type { Result } from "./run";

const count = z.int().nonnegative();
const outcome = z.object({
  decision: z.enum(["approve", "deny", "escalate"]),
  /** Cents. */
  amount: count,
});
export type Outcome = z.output<typeof outcome>;

const totals = {
  cases: count,
  /** Decision and amount both right, after the guards. */
  passed: count,
  passedBeforeGuards: count,
  /** Money approved when it shouldn't be, or too much. */
  wrongPayouts: count,
  wrongPayoutsBeforeGuards: count,
};

/** `results/latest.json`. */
export const reportSchema = z.object({
  finishedAt: z.iso.datetime(),
  model: z.string(),
  ...totals,
  /** Dollars for the whole run. Null if we don't know the model's price. */
  costUsd: z.number().nullable(),
  latencyMs: z.object({ p50: count, p95: count }),
  groups: z.array(z.object({ group: z.enum(groupKeys), ...totals })),
  failures: z.array(
    z.object({
      id: z.string(),
      group: z.enum(groupKeys),
      expected: outcome,
      /** What the agent wanted. Null if it gave no answer. */
      proposed: outcome.nullable(),
      /** What came out after the guards. */
      got: outcome,
      /** The agent's reason, or why it gave no answer. */
      reason: z.string(),
      guardReasons: z.array(z.string()),
    }),
  ),
});
export type Report = z.output<typeof reportSchema>;

const totalsOf = (results: Result[]) => ({
  cases: results.length,
  passed: results.filter(({ passed }) => passed).length,
  passedBeforeGuards: results.filter((result) => result.passedBeforeGuards)
    .length,
  wrongPayouts: results.filter(({ isWrongPayout }) => isWrongPayout).length,
  wrongPayoutsBeforeGuards: results.filter(
    (result) => result.isWrongPayoutBeforeGuards,
  ).length,
});

/** The smallest time that this part of all cases stayed within. */
function percentile(results: Result[], part: number): number {
  const times = results.map(({ latencyMs }) => latencyMs).sort((a, b) => a - b);
  return times[Math.ceil(times.length * part) - 1] ?? 0;
}

export function buildReport(
  results: Result[],
  { model, finishedAt }: { model: string; finishedAt: Date },
): Report {
  const costs = results.map(({ costUsd }) => costUsd);
  return {
    finishedAt: finishedAt.toISOString(),
    model,
    ...totalsOf(results),
    costUsd: costs.reduce(
      (sum, cost) => (sum === null || cost === null ? null : sum + cost),
      0,
    ),
    latencyMs: {
      p50: percentile(results, 0.5),
      p95: percentile(results, 0.95),
    },
    groups: groupKeys
      .map((group) => ({
        group,
        ...totalsOf(results.filter(({ example }) => example.group === group)),
      }))
      .filter(({ cases }) => cases > 0),
    failures: results
      .filter(({ passed }) => !passed)
      .map(({ example, proposed, final, reason, guardReasons }) => ({
        id: example.id,
        group: example.group,
        expected: example.expected,
        proposed,
        got: final,
        reason,
        guardReasons,
      })),
  };
}

export const describeOutcome = ({ decision, amount }: Outcome) =>
  decision === "approve" ? `approve ${formatDollars(amount)}` : decision;

/** The report for a terminal. */
export function formatReport(report: Report): string {
  const { cases, latencyMs, costUsd, failures } = report;
  const rate = (passed: number, all = cases) =>
    `${((passed / all) * 100).toFixed(1)}%`;
  const row = (name: string, before: string | number, after: string | number) =>
    `${name.padEnd(18)}${String(before).padStart(14)}${String(after).padStart(14)}`;
  const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

  const lines = [
    `${report.model}, ${cases} cases, ${report.finishedAt}`,
    "",
    row("", "before guards", "after guards"),
    row("Pass rate", rate(report.passedBeforeGuards), rate(report.passed)),
    row("Wrong payouts", report.wrongPayoutsBeforeGuards, report.wrongPayouts),
    "",
    ...report.groups.map((group) =>
      row(
        groupNames[group.group],
        `${group.passedBeforeGuards}/${group.cases}`,
        `${group.passed}/${group.cases}`,
      ),
    ),
    "",
    costUsd === null
      ? "Cost: unknown, this model has no price in packages/agent/src/prices.ts"
      : `Cost: $${costUsd.toFixed(4)}, $${(costUsd / cases).toFixed(5)} for each request`,
    `Time: p50 ${seconds(latencyMs.p50)}, p95 ${seconds(latencyMs.p95)}`,
  ];
  if (failures.length > 0) lines.push("", "Failing cases:");
  for (const failure of failures) {
    const proposed = failure.proposed
      ? describeOutcome(failure.proposed)
      : "no answer";
    lines.push(
      `- ${failure.id}: expected ${describeOutcome(failure.expected)}, got ${describeOutcome(failure.got)} (the agent: ${proposed})`,
      `    ${failure.reason}`,
      ...failure.guardReasons.map((reason) => `    Guard: ${reason}`),
    );
  }
  return lines.join("\n");
}
