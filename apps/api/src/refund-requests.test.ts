import { createPaidOrder } from "@workspace/core/testing";
import { refundRequests } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createTestApi, readJson, type TestApi } from "./testing";

let api: TestApi;
beforeAll(async () => {
  api = await createTestApi();
});
afterAll(() => api.close());

let keys = 0;
const create = (body: object | string, key = `request-${++keys}`) =>
  api.send("POST", "/v1/refund-requests", body, { "idempotency-key": key });
const newRequest = (change: object = {}) => ({
  order_id: `ord_${crypto.randomUUID()}`,
  customer_id: "cust_1",
  message: "My mug arrived broken.",
  ...change,
});
const jobsOf = async (id: string) => {
  const { rows } = await api.core.db.execute(sql`
    SELECT name, retry_limit FROM pgboss.job
     WHERE data->>'refund_request_id' = ${id}`);
  return rows;
};

it("saves a request with its job, answers right away, and reads it", async () => {
  const body = newRequest();
  const response = await create(body);
  expect(response.status).toBe(202);
  const request = await readJson(response);
  expect(request).toEqual({
    id: expect.stringMatching(/^rr_[0-9a-f]{32}$/),
    order_id: body.order_id,
    customer_id: "cust_1",
    status: "queued",
    amount: null,
    currency: null,
    reason: null,
    refund_id: null,
    created_at: expect.any(String),
    decided_at: null,
  });
  expect(await jobsOf(request.id)).toEqual([
    { name: "refund-request.run", retry_limit: 2 },
  ]);

  const read = await api.send("GET", `/v1/refund-requests/${request.id}`);
  expect(read.status).toBe(200);
  expect(await readJson(read)).toEqual(request);
});

it("shows the decision, the reason, the amount and the refund", async () => {
  const { core } = api;
  const { order, payment } = await createPaidOrder(api);
  const { id } = await readJson(
    await create(
      newRequest({ order_id: order.id, customer_id: order.customerId }),
    ),
  );
  const { approveRefundRequest } = await import("@workspace/core");
  await core.db
    .update(refundRequests)
    .set({ status: "needs_human", guardReasons: ["Internal detail"] })
    .where(eq(refundRequests.id, id));
  await approveRefundRequest(core, id, "user_1", {
    paymentId: payment.id,
    amount: 2400,
  });
  const read = await readJson(
    await api.send("GET", `/v1/refund-requests/${id}`),
  );
  expect(read).toMatchObject({
    status: "approved",
    amount: 2400,
    currency: "USD",
    reason: "Approved after a review.",
    refund_id: expect.stringMatching(/^ref_/),
    decided_at: expect.any(String),
  });
  // Who decided and what the guards said stays inside.
  expect(JSON.stringify(read)).not.toMatch(/user_1|Internal detail/);
});

it("a repeated request returns the first one, and a second one for the order gets 409", async () => {
  const body = newRequest();
  const [first, second] = [
    await create(body, "same"),
    await create(body, "same"),
  ];
  expect(second.status).toBe(202);
  expect(second.headers.get("idempotent-replayed")).toBe("true");
  expect((await readJson(second)).id).toBe((await readJson(first)).id);

  const other = await create(body);
  expect(other.status).toBe(409);
  expect((await readJson(other)).error.code).toBe("refund_request_open");
  const reused = await create({ ...body, message: "Other" }, "same");
  expect(reused.status).toBe(422);
});

it.each([
  ["no message", { message: undefined }],
  ["an empty message", { message: "" }],
  ["a message over 4,000 characters", { message: "a".repeat(4001) }],
  ["a character that can't be saved", { message: "a\u0000" }],
  ["no order", { order_id: undefined }],
  ["no customer", { customer_id: undefined }],
  ["a field it doesn't know", { amount: 100 }],
])("refuses %s", async (_, change) => {
  const response = await create(newRequest(change));
  expect(response.status).toBe(400);
  expect((await readJson(response)).error.code).toBe("invalid_request");
});

it("needs an Idempotency-Key, and says 404 for an unknown request", async () => {
  const response = await api.send("POST", "/v1/refund-requests", newRequest());
  expect(response.status).toBe(400);
  expect((await readJson(response)).error.code).toBe(
    "idempotency_key_required",
  );
  expect((await api.send("GET", "/v1/refund-requests/rr_x")).status).toBe(404);
});

it("never logs the customer's message", async () => {
  const message = "My phone number is 555-0100.";
  await create(newRequest({ message }));
  await create(newRequest({ message, extra: message }));
  expect(api.logs.length).toBeGreaterThan(0);
  expect(api.logs.join("")).not.toContain("555-0100");
});
