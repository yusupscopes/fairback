import { payments } from "@workspace/db";
import { expect, it } from "vitest";
import { newId } from "./ids";
import { canChangePayment } from "./status";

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

it("makes IDs from a prefix and 32 hex characters", () => {
  expect(newId("pay")).toMatch(/^pay_[0-9a-f]{32}$/);
  expect(newId("pay")).not.toBe(newId("pay"));
});
