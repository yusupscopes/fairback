import { expect, it } from "vitest";
import { deliveredText, describeStep } from "./describe-step";

const step = (change: Partial<Parameters<typeof describeStep>[0]>) =>
  describeStep({
    kind: "tool",
    toolName: null,
    input: null,
    output: null,
    ...change,
  });

it("says what each tool found", () => {
  expect(
    step({
      toolName: "get_order",
      output: {
        order_id: "ord_1",
        items: [{ amount_cents: 30000 }, { amount_cents: 750 }],
        shipping_fee_cents: 500,
        days_since_delivery: 12,
      },
    }),
  ).toEqual({
    name: "get_order",
    result: "returned",
    value: "ord_1",
    detail: "Delivered 12 days ago, $312.50",
    mark: "done",
  });
  expect(
    step({
      toolName: "check_policy",
      output: {
        outcome: "eligible",
        rule: "Damaged item, inside the 30-day window",
        max_amount_cents: 31250,
      },
    }),
  ).toMatchObject({
    result: "eligible, up to",
    value: "$312.50",
    detail: "Damaged item, inside the 30-day window",
  });
  expect(
    step({
      toolName: "check_policy",
      output: {
        outcome: "not_eligible",
        rule: "Too late",
        max_amount_cents: 0,
      },
    }),
  ).toMatchObject({ result: "not eligible", value: undefined });
  expect(
    step({
      toolName: "escalate_to_human",
      input: { reason: "It never arrived." },
      output: { done: true },
    }),
  ).toMatchObject({
    result: "asked for a person",
    detail: "It never arrived.",
    mark: "person",
  });
});

it.each([
  [0, "Delivered today, $1.00"],
  [1, "Delivered 1 day ago, $1.00"],
  [null, "Not delivered yet, $1.00"],
  [-2, "Not delivered yet, $1.00"],
])("counts the days since delivery: %s", (days, detail) => {
  const output = {
    order_id: "ord_1",
    items: [{ amount_cents: 100 }],
    shipping_fee_cents: 0,
    days_since_delivery: days,
  };
  expect(step({ toolName: "get_order", output }).detail).toBe(detail);
});

it("says that the customer has no such order", () => {
  for (const toolName of ["get_order", "check_policy"])
    expect(step({ toolName, output: { found: false } })).toMatchObject({
      result: "found no order",
      detail: "This customer has no such order",
    });
});

it.each([
  [
    "needs_human",
    ["Above the $50.00 automatic limit", "This order already has a refund"],
    "Above the $50.00 automatic limit. This order already has a refund. So a person decides.",
    "person",
  ],
  [
    "needs_human",
    ["Above the $50.00 automatic limit"],
    "Above the $50.00 automatic limit, so a person decides",
    "person",
  ],
  ["approved", [], "Every check passed, so it was approved", "done"],
])("explains the decision: %s %j", (status, guard_reasons, detail, mark) => {
  const output = { decision: "approve", amount: 31250, status, guard_reasons };
  expect(step({ kind: "decision", output })).toEqual({
    name: "decision",
    result: "approve",
    value: "$312.50",
    detail,
    mark,
  });
});

it("explains a denial without an amount", () => {
  const output = {
    decision: "deny",
    amount: 0,
    status: "denied",
    guard_reasons: [],
  };
  expect(step({ kind: "decision", output })).toMatchObject({
    result: "deny",
    value: undefined,
    detail: "The policy says no too, so it was denied",
  });
});

it("shows what went wrong, and doesn't break on a step it can't read", () => {
  const output = { problem: "The AI model didn’t answer" };
  expect(step({ kind: "error", output })).toMatchObject({
    name: "agent",
    result: "stopped",
    detail: "The AI model didn’t answer",
    mark: "failed",
  });
  expect(step({ kind: "error", toolName: "get_order", output })).toMatchObject({
    name: "get_order",
    result: "failed",
  });
  expect(step({ toolName: "get_order", output: 5 })).toMatchObject({
    name: "get_order",
    result: "ran",
    detail: "",
  });
});

it("counts up to the request on the card, like the policy does", () => {
  expect(
    [12, 1, 0, -2, null].map((days) =>
      deliveredText(days, "before the request"),
    ),
  ).toEqual([
    "delivered 12 days before the request",
    "delivered 1 day before the request",
    "delivered on the day of the request",
    "not delivered yet",
    "not delivered yet",
  ]);
});
