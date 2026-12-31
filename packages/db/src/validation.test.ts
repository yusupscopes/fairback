import { expect, it } from "vitest";
import {
  dollarsToCents,
  newApiKeyForm,
  refundDecision,
  refundForm,
} from "./validation";

it.each([
  ["$24.00", 2400],
  ["24", 2400],
  [" 24.05 ", 2405],
  ["$0.01", 1],
  ["1,250.00", 125_000],
  // 1.15 * 100 is 114.99999999999999 as a decimal number.
  ["1.15", 115],
  ["$999999999.99", 99_999_999_999],
])("reads %j as %i cents", (typed, cents) => {
  expect(dollarsToCents.parse(typed)).toBe(cents);
});

it.each([
  "",
  "$",
  "0",
  "0.00",
  "-5",
  "24.5",
  "24.005",
  "24,50",
  "1,25",
  "12,34.00",
  "1.250,00",
  "€24.00",
  "24.00 USD",
  "2e3",
  "0x10",
  "Infinity",
  "٢٤",
  "24.00\n25.00",
  "1234567890",
])("refuses %j, because it isn't a clear amount", (typed) => {
  expect(dollarsToCents.safeParse(typed).success).toBe(false);
});

const refund = {
  paymentId: "pay_1",
  amount: "$24.00",
  reason: "Damaged",
  requestId: "0b9f2f5e-6a0f-4b8c-9d55-0f0c6a6f1a11",
};

it("a refund form gives cents, and refuses any other field", () => {
  expect(refundForm.parse(refund)).toEqual({ ...refund, amount: 2400 });
  for (const extra of [
    { status: "succeeded" },
    { createdBy: "someone" },
    { currency: "USD" },
  ]) {
    expect(refundForm.safeParse({ ...refund, ...extra }).success).toBe(false);
  }
  expect(refundForm.safeParse({ ...refund, reason: "  " }).success).toBe(false);
});

it("an unclear refund can't be decided without the tick", () => {
  expect(
    refundDecision.safeParse({ id: "ref_1", checkedStripe: false }).success,
  ).toBe(false);
  expect(refundDecision.safeParse({ id: "ref_1" }).success).toBe(false);
});

it("an API key's name can't carry other fields", () => {
  expect(newApiKeyForm.safeParse({ name: "Shop" }).success).toBe(true);
  expect(
    newApiKeyForm.safeParse({ name: "Shop", keyHash: "mine" }).success,
  ).toBe(false);
});
