import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { orders, payments, timelineEvents } from "./schema";
import { seed } from "./seed";
import { createTestDb } from "./testing";

const NOW = new Date("2026-06-30T15:30:00Z");
const DAY = 24 * 60 * 60 * 1000;
let test: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  test = await createTestDb();
});
afterAll(() => test.close());

const readAll = async () => ({
  orders: await test.db.select().from(orders).orderBy(orders.id),
  payments: await test.db.select().from(payments).orderBy(payments.id),
  events: await test.db
    .select()
    .from(timelineEvents)
    .orderBy(timelineEvents.id),
});

it("makes 200 orders with payments, and a second run changes nothing", async () => {
  await seed(test.db, NOW);
  const first = await readAll();
  expect(first.orders).toHaveLength(200);
  expect(first.payments).toHaveLength(200);

  await seed(test.db, NOW);
  expect(await readAll()).toEqual(first);
  // Also on another day, when the dates would be different.
  await seed(test.db, new Date(NOW.getTime() + 3 * DAY));
  expect(await readAll()).toEqual(first);
});

it("makes the same data in an empty database", async () => {
  const withoutTimes = ({
    orders,
    payments,
  }: Awaited<ReturnType<typeof readAll>>) => JSON.stringify([orders, payments]);
  const first = withoutTimes(await readAll());
  await test.db.execute(
    sql`TRUNCATE orders, payments, timeline_events CASCADE`,
  );
  // Later on the same day.
  await seed(test.db, new Date("2026-06-30T23:59:00Z"));
  expect(withoutTimes(await readAll())).toBe(first);
});

it("keeps what is already there", async () => {
  await test.db.execute(
    sql`UPDATE orders SET customer_id = 'mine' WHERE id = 'ord_10001'`,
  );
  await seed(test.db, NOW);
  const [order] = await test.db
    .select()
    .from(orders)
    .where(sql`id = 'ord_10001'`);
  expect(order?.customerId).toBe("mine");
});

it("covers what the refund policy looks at, and nothing is in the future", async () => {
  const all = await readAll();
  const ages = all.orders.flatMap(({ deliveredAt }) =>
    deliveredAt ? [(NOW.getTime() - deliveredAt.getTime()) / DAY] : [],
  );
  const count = (from: number, to: number) =>
    ages.filter((age) => age >= from && age < to).length;
  expect(Math.min(...ages)).toBeGreaterThan(0);
  expect(count(0, 14)).toBeGreaterThan(20);
  expect(count(15, 30)).toBeGreaterThan(20);
  expect(count(31, 365)).toBeGreaterThan(20);
  expect(ages.length).toBeLessThan(200);

  const items = all.orders.flatMap((order) => order.items);
  expect(items.some((item) => item.final_sale)).toBe(true);
  expect(items.some((item) => item.amount > 5000)).toBe(true);
  const customers = new Set(all.orders.map((order) => order.customerId));
  expect(customers.size).toBeLessThan(200);
});

it("every payment is for its order's full price and customer, and is over", async () => {
  const all = await readAll();
  for (const payment of all.payments) {
    const order = all.orders.find(({ id }) => id === payment.orderId);
    if (!order) throw new Error(`${payment.id} has no order`);
    const total = order.items.reduce(
      (sum, item) => sum + item.amount,
      order.shippingFee,
    );
    if (order.customerId !== "mine")
      expect(payment.customerId).toBe(order.customerId);
    expect(payment).toMatchObject({ provider: "fake", amount: total });
    expect(payment.id).toMatch(/^pay_[0-9a-f]{32}$/);
    expect(payment.status).toMatch(/^(succeeded|failed|expired)$/);
    // Nobody ships an order that wasn't paid.
    if (payment.status !== "succeeded") expect(order.shippedAt).toBeNull();
    expect(payment.createdAt.getTime()).toBeLessThan(NOW.getTime());
    const types = all.events
      .filter((event) => event.paymentId === payment.id)
      .map((event) => event.type);
    expect(types).toEqual([
      "payment.created",
      "payment.pending",
      `payment.${payment.status}`,
    ]);
  }
  const paid = all.payments.filter(({ status }) => status === "succeeded");
  expect(paid.length).toBeGreaterThan(170);
  expect(paid.length).toBeLessThan(200);
});
