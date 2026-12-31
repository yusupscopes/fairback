import type { TimelineEvent } from "@workspace/core";
import { formatDollars } from "@workspace/core/money";
import { shortId } from "@/lib/ids";

type Described = { title: string; detail: string };
type Event = Pick<
  TimelineEvent,
  "type" | "actor" | "data" | "refundId" | "refundAmount" | "by"
>;

/** Who told us what Stripe says. */
function howWeKnow({ actor, by }: Event) {
  if (actor === "webhook") return "Confirmed with Stripe after a webhook";
  if (actor === "reconcile") return "Found in a regular check of Stripe";
  if (actor === "api") return "Stripe answered right away";
  return `Found when ${by.user ?? "someone"} checked Stripe`;
}

/** Puts one line of the timeline into words. */
export function describeEvent(event: Event, amount: number): Described {
  const { type, data, by } = event;
  const refund = event.refundId ? shortId(event.refundId) : "";
  const code = typeof data.failure_code === "string" ? data.failure_code : "";
  const attempt = typeof data.attempt === "number" ? data.attempt : undefined;

  switch (type) {
    case "payment.created":
      return {
        title: "Payment created",
        detail: by.apiKey ? `By API key ${by.apiKey}` : "By an API key",
      };
    case "payment.pending":
      return {
        title: "Checkout link ready",
        detail: "Stripe opened a checkout page",
      };
    case "payment.succeeded":
      return {
        title: `Paid ${formatDollars(amount)}`,
        detail: howWeKnow(event),
      };
    case "payment.failed":
      return { title: "Payment failed", detail: `Reason: ${code}` };
    case "payment.expired":
      return {
        title: "Checkout link expired",
        detail: "The customer didn’t pay in time",
      };
    case "refund.created":
      return {
        title: `Refund of ${formatDollars(event.refundAmount ?? 0)} created`,
        detail: `By ${
          by.apiKey
            ? `API key ${by.apiKey}`
            : (by.user ??
              (event.actor === "agent" ? "the agent" : "an API key"))
        }`,
      };
    case "refund.processing":
      if (attempt !== undefined) {
        return {
          title: "Refund sent again",
          detail: `${refund}, try ${attempt}, by ${by.user ?? "a person"}`,
        };
      }
      return event.actor === "api" || event.actor === "reconcile"
        ? { title: "Refund sent to Stripe", detail: `${refund}, try 1` }
        : {
            title: "Stripe is working on the refund",
            detail: howWeKnow(event),
          };
    case "refund.succeeded":
      return { title: "Refund confirmed", detail: howWeKnow(event) };
    case "refund.failed":
      return code === "marked_as_failed"
        ? {
            title: "Refund marked as failed",
            detail: `${refund}, by ${by.user ?? "a person"}`,
          }
        : { title: "Refund failed", detail: `${refund}, reason: ${code}` };
    case "refund.needs_review":
      return {
        title: "Refund is unclear",
        detail: "Stripe gave no clear answer. A person has to decide.",
      };
    default:
      return { title: type, detail: "" };
  }
}
