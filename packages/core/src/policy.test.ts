import type { OrderItem } from "@workspace/db";
import { expect, it } from "vitest";
import { checkPolicy } from "./policy";

const ASKED_AT = new Date("2026-06-30T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const HOUR = DAY / 24;

const item = (sku: string, amount: number, final_sale = false): OrderItem => ({
  sku,
  name: sku,
  amount,
  final_sale,
});
const mug = item("mug", 2400);
const lamp = item("lamp", 4000);
const sock = item("sock", 900, true);

const orderOf = (
  items: OrderItem[],
  {
    daysAgo = 5,
    shippingFee = 500,
  }: { daysAgo?: number; shippingFee?: number } = {},
) => ({
  items,
  shippingFee,
  deliveredAt: new Date(ASKED_AT.getTime() - daysAgo * DAY),
});
const check = (
  order: Parameters<typeof checkPolicy>[0],
  claim: Parameters<typeof checkPolicy>[1]["claim"],
  itemSkus: string[],
) => checkPolicy(order, { claim, itemSkus }, ASKED_AT);

it.each([
  ["changed_mind", 0, "eligible"],
  ["changed_mind", 14, "eligible"],
  ["changed_mind", 14 + 23 / 24, "eligible"],
  ["changed_mind", 15, "not_eligible"],
  ["damaged", 15, "eligible"],
  ["damaged", 30, "eligible"],
  ["damaged", 30 + 23 / 24, "eligible"],
  ["damaged", 31, "not_eligible"],
  ["wrong_item", 30, "eligible"],
  ["wrong_item", 31, "not_eligible"],
] as const)("%s, %d days after delivery: %s", (claim, daysAgo, outcome) => {
  const result = check(orderOf([mug], { daysAgo }), claim, ["mug"]);
  expect(result.outcome).toBe(outcome);
  expect(result.maxAmount > 0).toBe(outcome === "eligible");
});

it("a changed mind gives back the item price only", () => {
  expect(check(orderOf([mug]), "changed_mind", ["mug"])).toEqual({
    outcome: "eligible",
    rule: "Changed mind, inside the 14-day window",
    maxAmount: 2400,
  });
});

it("a damaged or wrong item gives back shipping only if every item is affected", () => {
  const order = orderOf([mug, lamp]);
  expect(check(order, "damaged", ["mug"]).maxAmount).toBe(2400);
  expect(check(order, "damaged", ["mug", "lamp"]).maxAmount).toBe(6900);
  expect(check(order, "wrong_item", ["lamp", "mug"]).maxAmount).toBe(6900);
});

it("a final-sale item only comes back if it is damaged or wrong", () => {
  const order = orderOf([mug, sock]);
  expect(check(order, "changed_mind", ["sock"])).toMatchObject({
    outcome: "not_eligible",
    maxAmount: 0,
  });
  expect(check(order, "damaged", ["sock"]).maxAmount).toBe(900);
  // The other item still counts.
  expect(check(order, "changed_mind", ["sock", "mug"])).toMatchObject({
    outcome: "eligible",
    maxAmount: 2400,
  });
});

it("counts an item once for each time it is named, and never more than the order has", () => {
  const two = orderOf([mug, mug, lamp]);
  expect(check(two, "changed_mind", ["mug"]).maxAmount).toBe(2400);
  expect(check(two, "changed_mind", ["mug", "mug"]).maxAmount).toBe(4800);
  expect(check(two, "changed_mind", ["mug", "mug", "mug"]).outcome).toBe(
    "ask_person",
  );
});

it("takes the lowest price if the same item was sold for two", () => {
  const order = orderOf([mug, item("mug", 1000), item("mug", 5000, true)]);
  expect(check(order, "damaged", ["mug"]).maxAmount).toBe(1000);
  // One of the three is final sale, and nobody said which one it is about.
  expect(check(order, "changed_mind", ["mug"]).outcome).toBe("ask_person");
});

it.each([
  ["it never arrived", orderOf([mug]), "not_received", ["mug"]],
  ["no rule covers the claim", orderOf([mug]), "other", ["mug"]],
  ["no item is named", orderOf([mug]), "damaged", []],
  ["the item isn't in the order", orderOf([mug]), "damaged", ["car"]],
  [
    "the order has no delivery date",
    { ...orderOf([mug]), deliveredAt: null },
    "changed_mind",
    ["mug"],
  ],
  [
    "the delivery is later than the request",
    orderOf([mug], { daysAgo: -HOUR / DAY }),
    "damaged",
    ["mug"],
  ],
  ["the item was free", orderOf([item("gift", 0)]), "changed_mind", ["gift"]],
] as const)("asks a person if %s", (_, order, claim, skus) => {
  expect(check(order, claim, [...skus])).toMatchObject({
    outcome: "ask_person",
    maxAmount: 0,
  });
});
