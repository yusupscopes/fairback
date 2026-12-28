import { orders } from "@workspace/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createTestApi, readJson, type TestApi } from "./testing";

let api: TestApi;
beforeAll(async () => {
  api = await createTestApi();
});
afterAll(() => api.close());

const order = {
  customer_id: "cust-88",
  currency: "USD",
  items: [{ sku: "MUG", name: "Mug", amount: 2400, final_sale: true }],
  shipping_fee: 500,
  shipped_at: "2026-12-01T10:00:00Z",
  delivered_at: "2026-12-03T17:30:00+07:00",
};
const put = (id: string, body: unknown) =>
  api.send("PUT", `/v1/orders/${id}`, body);

it("creates an order, and a second call replaces it", async () => {
  const created = await put("order-1042", order);
  expect(created.status).toBe(201);
  expect(await readJson(created)).toEqual({
    id: "order-1042",
    ...order,
    shipped_at: "2026-12-01T10:00:00.000Z",
    delivered_at: "2026-12-03T10:30:00.000Z",
    created_at: expect.any(String),
    updated_at: expect.any(String),
  });

  const { customer_id, currency, items } = order;
  const replaced = await put("order-1042", { customer_id, currency, items });
  expect(replaced.status).toBe(200);
  expect(await readJson(replaced)).toMatchObject({
    shipping_fee: 0,
    shipped_at: null,
    delivered_at: null,
  });
  const rows = await api.core.db
    .select()
    .from(orders)
    .where(eq(orders.id, "order-1042"));
  expect(rows).toHaveLength(1);
  expect(rows[0]?.updatedAt.getTime()).toBeGreaterThan(
    rows[0]?.createdAt.getTime() ?? 0,
  );
});

it("answers 201 only once when the same new order is sent many times at once", async () => {
  const responses = await Promise.all(
    Array.from({ length: 10 }, () => put("order-race", order)),
  );
  const statuses = responses.map((response) => response.status).sort();
  expect(statuses).toEqual([...Array(9).fill(200), 201]);
});

it("lets a payment point to an order", async () => {
  await put("order-7", order);
  const response = await api.send(
    "POST",
    "/v1/payments",
    {
      amount: 2900,
      currency: "USD",
      order_id: "order-7",
      success_url: "https://shop.example/thanks",
      cancel_url: "https://shop.example/cart",
    },
    { "idempotency-key": "order-7" },
  );
  expect(response.status).toBe(201);
  expect((await readJson(response)).order_id).toBe("order-7");
});

it("refuses facts that can't be right", async () => {
  const item = order.items[0];
  for (const change of [
    { currency: "IDR" },
    { items: [] },
    { items: [{ ...item, amount: -1 }] },
    { items: [{ ...item, amount: 1.5 }] },
    { items: [{ ...item, note: "extra" }] },
    { items: [{ ...item, name: "a\u0000b" }] },
    { shipping_fee: -1 },
    { shipped_at: "yesterday" },
    { shipped_at: "0000-01-01T00:00:00Z" },
    { shipped_at: "1999-12-31T23:59:59Z" },
    { delivered_at: "2100-01-01T00:00:00Z" },
    { delivered_at: "9999-12-31T23:59:59-14:00" },
    { customer_id: "" },
    { id: "order-2" },
    { created_at: "2020-01-01T00:00:00Z" },
  ]) {
    const response = await put("order-1", { ...order, ...change });
    expect([change, response.status]).toEqual([change, 400]);
  }
  expect((await put("x".repeat(256), order)).status).toBe(400);
});
