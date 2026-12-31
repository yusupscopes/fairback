import { expect, it } from "vitest";
import { safeNext } from "./safe-next";

it.each([
  "https://evil.com",
  "//evil.com",
  "/\\evil.com",
  "/..//evil.com",
  "javascript:alert(1)",
  // The same tricks, written differently.
  "\\\\evil.com",
  "/\t/evil.com",
  " //evil.com",
  "/./\\evil.com",
  "http:evil.com",
  "payments",
  "",
  undefined,
  ["/refunds", "//evil.com"],
])("T18: %j leads to /payments", (next) => {
  expect(safeNext(next)).toBe("/payments");
});

it.each([
  "/refunds",
  "/payments/pay_1",
  "/webhooks?status=failed&event=3",
])("%s is a page of the dashboard, so it stays", (next) => {
  expect(safeNext(next)).toBe(next);
});
