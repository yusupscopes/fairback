import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { payments, refundRequests } from "./schema";
import { createTestDb } from "./testing";

let test: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  test = await createTestDb();
});
afterAll(() => test.close());

const payment = (id: string) => ({
  id,
  provider: "fake" as const,
  amount: 4500,
  currency: "USD" as const,
  successUrl: "https://shop.example/thanks",
  cancelUrl: "https://shop.example/cart",
});
const brokeRule = (constraint: string) => ({ cause: { constraint } });

describe("the database itself refuses", () => {
  it("refunds above the payment amount", async () => {
    await test.db.insert(payments).values(payment("pay_1"));
    const reserve = (amount: number) =>
      test.db
        .update(payments)
        .set({ amountRefundReserved: amount })
        .where(eq(payments.id, "pay_1"));

    await reserve(4500);
    await expect(reserve(4501)).rejects.toMatchObject(
      brokeRule("refund_within_amount"),
    );
    await expect(reserve(-1)).rejects.toMatchObject(
      brokeRule("refund_within_amount"),
    );
  });

  it("an amount of zero, and a status or currency it doesn't know", async () => {
    const insert = (change: object) =>
      test.db.insert(payments).values({ ...payment("pay_2"), ...change });

    await expect(insert({ amount: 0 })).rejects.toMatchObject(
      brokeRule("payments_amount_check"),
    );
    await expect(insert({ status: "paid" })).rejects.toMatchObject(
      brokeRule("payments_status_check"),
    );
    await expect(insert({ currency: "IDR" })).rejects.toMatchObject(
      brokeRule("payments_currency_check"),
    );
  });

  it("a second open refund request for one order, but not a new one after a decision", async () => {
    const insert = (id: string) =>
      test.db.insert(refundRequests).values({
        id,
        orderId: "order-1",
        customerId: "cust-1",
        message: "It broke",
      });

    await insert("rr_1");
    await expect(insert("rr_2")).rejects.toMatchObject(
      brokeRule("one_open_request_per_order"),
    );
    await test.db.update(refundRequests).set({ status: "denied" });
    await insert("rr_3");
  });
});

describe("createTestDb", () => {
  it("gives each caller its own empty database", async () => {
    const other = await createTestDb();
    expect(await other.db.select().from(payments)).toEqual([]);
    await other.close();
  });
});
