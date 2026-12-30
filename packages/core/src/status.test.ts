import { payments, refunds } from "@workspace/db";
import { expect, it } from "vitest";
import { newId } from "./ids";
import { canChangePayment, canChangeRefund } from "./status";

it("allows exactly the payment changes in SPEC.md section 7", () => {
  const statuses = payments.status.enumValues;
  const allowed = statuses.flatMap((from) =>
    statuses
      .filter((to) => canChangePayment(from, to))
      .map((to) => `${from} > ${to}`),
  );
  expect(allowed.sort()).toEqual([
    "created > failed",
    "created > pending",
    "expired > succeeded",
    "failed > succeeded",
    "pending > expired",
    "pending > failed",
    "pending > succeeded",
  ]);
});

it("allows exactly the refund changes in SPEC.md section 8", () => {
  const statuses = refunds.status.enumValues;
  const allowed = statuses.flatMap((from) =>
    statuses
      .filter((to) => canChangeRefund(from, to))
      .map((to) => `${from} > ${to}`),
  );
  expect(allowed.sort()).toEqual([
    "failed > succeeded",
    "needs_review > failed",
    "needs_review > processing",
    "needs_review > succeeded",
    "pending > processing",
    "processing > failed",
    "processing > needs_review",
    "processing > succeeded",
    "succeeded > failed",
  ]);
});

it("makes IDs from a prefix and 32 hex characters", () => {
  expect(newId("pay")).toMatch(/^pay_[0-9a-f]{32}$/);
  expect(newId("pay")).not.toBe(newId("pay"));
});
