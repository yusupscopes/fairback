import type { RequestDetails } from "@workspace/core";
import { formatDollars } from "@workspace/core/money";
import { z } from "zod";

type Step = Pick<
  RequestDetails["steps"][number],
  "kind" | "toolName" | "input" | "output"
>;
type Described = {
  /** The tool, or what the step was. */
  name: string;
  result: string;
  /** An ID or an amount, right after the result. */
  value?: string;
  detail: string;
  mark: "done" | "person" | "failed";
};

// Steps are saved as JSON. An old or unknown form shows less, but never breaks the page.
const noOrder = z.object({ found: z.literal(false) });
const order = z.object({
  order_id: z.string(),
  items: z.array(z.object({ amount_cents: z.number() })),
  shipping_fee_cents: z.number(),
  days_since_delivery: z.number().nullable(),
});
const policy = z.object({
  outcome: z.enum(["eligible", "not_eligible", "ask_person"]),
  rule: z.string(),
  max_amount_cents: z.number(),
});
const decision = z.object({
  decision: z.enum(["approve", "deny", "escalate"]),
  amount: z.number(),
  status: z.enum(["approved", "denied", "needs_human"]),
  guard_reasons: z.array(z.string()),
});

/** `since` says what the days were counted from. */
export const deliveredText = (
  days: number | null,
  since: "ago" | "before the request" = "ago",
) => {
  // The policy treats a date in the future the same way.
  if (days === null || days < 0) return "not delivered yet";
  if (days === 0)
    return since === "ago"
      ? "delivered today"
      : "delivered on the day of the request";
  return `delivered ${days} ${days === 1 ? "day" : "days"} ${since}`;
};
const startSentence = (text: string) =>
  text.charAt(0).toUpperCase() + text.slice(1);

/** Puts one step of the agent into words. */
export function describeStep({
  kind,
  toolName,
  input,
  output,
}: Step): Described {
  if (kind === "decision") return describeDecision(output);
  if (kind === "error") {
    const parsed = z.object({ problem: z.string() }).safeParse(output);
    return {
      name: toolName ?? "agent",
      result: toolName ? "failed" : "stopped",
      detail: parsed.data?.problem ?? "",
      mark: "failed",
    };
  }
  const name = toolName ?? "tool";
  const done = { name, mark: "done" as const };
  if (toolName === "escalate_to_human") {
    const parsed = z.object({ reason: z.string() }).safeParse(input);
    return {
      name,
      result: "asked for a person",
      detail: parsed.data?.reason ?? "",
      mark: "person",
    };
  }
  if (noOrder.safeParse(output).success) {
    return {
      ...done,
      result: "found no order",
      detail: "This customer has no such order",
    };
  }
  const found = order.safeParse(output).data;
  if (toolName === "get_order" && found) {
    const total = found.items.reduce(
      (sum, item) => sum + item.amount_cents,
      found.shipping_fee_cents,
    );
    return {
      ...done,
      result: "returned",
      value: found.order_id,
      detail: `${startSentence(deliveredText(found.days_since_delivery))}, ${formatDollars(total)}`,
    };
  }
  const answer = policy.safeParse(output).data;
  if (toolName === "check_policy" && answer) {
    const isEligible = answer.outcome === "eligible";
    return {
      ...done,
      result: isEligible
        ? "eligible, up to"
        : answer.outcome === "not_eligible"
          ? "not eligible"
          : "a person has to decide",
      value: isEligible ? formatDollars(answer.max_amount_cents) : undefined,
      detail: answer.rule,
    };
  }
  return { ...done, result: "ran", detail: "" };
}

function describeDecision(output: unknown): Described {
  const parsed = decision.safeParse(output).data;
  if (!parsed)
    return { name: "decision", result: "saved", detail: "", mark: "done" };
  const { status, amount, guard_reasons: reasons } = parsed;
  const needsPerson =
    reasons.length === 1
      ? `${reasons[0]}, so a person decides`
      : [...reasons, "So a person decides"].map((text) => `${text}.`).join(" ");
  return {
    name: "decision",
    result: parsed.decision,
    value: parsed.decision === "approve" ? formatDollars(amount) : undefined,
    detail:
      status === "needs_human"
        ? needsPerson
        : status === "approved"
          ? "Every check passed, so it was approved"
          : "The policy says no too, so it was denied",
    mark: status === "needs_human" ? "person" : "done",
  };
}
