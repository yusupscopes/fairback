import { createPaidPayment, createTestPayment } from "@workspace/core/testing";
import {
  idempotencyKeys,
  payments,
  refunds,
  timelineEvents,
} from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createTestApi, readJson, type TestApi } from "./testing";

let api: TestApi;
beforeAll(async () => {
  api = await createTestApi();
});
afterAll(() => api.close());

let keys = 0;
const nextKey = () => `refund-${++keys}`;
const create = (body: object | string, key = nextKey()) =>
  api.send("POST", "/v1/refunds", body, { "idempotency-key": key });
const paid = async () => (await createPaidPayment(api)).id;
const reserved = async (id: string) => {
  const [row] = await api.core.db
    .select()
    .from(payments)
    .where(eq(payments.id, id));
  return row?.amountRefundReserved;
};
const refundsOf = (paymentId: string) =>
  api.core.db.select().from(refunds).where(eq(refunds.paymentId, paymentId));
const jobsOf = async (refundId: string) => {
  const { rows } = await api.core.db.execute(sql`
    SELECT name, retry_limit FROM pgboss.job WHERE data->>'refund_id' = ${refundId}`);
  return rows;
};

it("creates a refund, its job and its timeline event, and reads it", async () => {
  const payment_id = await paid();
  const response = await create({
    payment_id,
    amount: 1500,
    reason: "Damaged",
  });
  expect(response.status).toBe(201);
  const refund = await readJson(response);
  expect(refund).toEqual({
    id: expect.stringMatching(/^ref_[0-9a-f]{32}$/),
    payment_id,
    status: "pending",
    amount: 1500,
    currency: "USD",
    reason: "Damaged",
    failure_code: null,
    created_at: expect.any(String),
  });
  expect(await reserved(payment_id)).toBe(1500);
  expect(await jobsOf(refund.id)).toEqual([
    { name: "refund.execute", retry_limit: 5 },
  ]);
  expect(await refundsOf(payment_id)).toMatchObject([
    { createdBy: api.apiKeyId, attempt: 1, callStartedAt: null },
  ]);
  const events = await api.core.db
    .select()
    .from(timelineEvents)
    .where(eq(timelineEvents.refundId, refund.id));
  expect(events).toMatchObject([
    {
      paymentId: payment_id,
      type: "refund.created",
      actor: "api",
      data: { api_key_id: api.apiKeyId },
    },
  ]);
  // The API never calls the provider for a refund. The job does.
  expect(api.fake.refundCalls).toEqual([]);

  const read = await api.send("GET", `/v1/refunds/${refund.id}`);
  expect(read.status).toBe(200);
  expect(await readJson(read)).toEqual(refund);
});

it("T9: ten refunds at once for the full amount: exactly one succeeds", async () => {
  const payment_id = await paid();
  const responses = await Promise.all(
    Array.from({ length: 10 }, () =>
      create({ payment_id, amount: 4500, reason: "Damaged" }),
    ),
  );
  const statuses = responses.map((response) => response.status).sort();
  expect(statuses).toEqual([201, ...Array(9).fill(409)]);
  for (const response of responses) {
    if (response.status === 409) {
      expect((await readJson(response)).error.code).toBe(
        "refund_exceeds_payment",
      );
    }
  }
  expect(await refundsOf(payment_id)).toHaveLength(1);
  expect(await reserved(payment_id)).toBe(4500);
});

it("lets partial refunds at once through up to the amount, and not one cent more", async () => {
  const payment_id = await paid();
  const responses = await Promise.all(
    Array.from({ length: 10 }, () =>
      create({ payment_id, amount: 1000, reason: "Damaged" }),
    ),
  );
  expect(responses.filter((response) => response.status === 201)).toHaveLength(
    4,
  );
  expect(await reserved(payment_id)).toBe(4000);

  const tooMuch = await create({ payment_id, amount: 501, reason: "Damaged" });
  expect(tooMuch.status).toBe(409);
  expect((await readJson(tooMuch)).error).toMatchObject({
    code: "refund_exceeds_payment",
    message: "Only $5.00 can still be refunded.",
  });
  const rest = await create({ payment_id, amount: 500, reason: "Damaged" });
  expect(rest.status).toBe(201);
});

it("refunds everything that is left when no amount is sent, also ten times at once", async () => {
  const payment_id = await paid();
  await create({ payment_id, amount: 1205, reason: "Damaged" });
  const responses = await Promise.all(
    Array.from({ length: 10 }, () => create({ payment_id, reason: "Rest" })),
  );
  const made = responses.filter((response) => response.status === 201);
  expect(made).toHaveLength(1);
  expect(made[0] && (await readJson(made[0])).amount).toBe(3295);
  expect(await reserved(payment_id)).toBe(4500);
});

it("waits for another refund before it decides what is left", async () => {
  const payment_id = await paid();
  let response: ReturnType<typeof create> | undefined;
  await api.core.db.transaction(async (tx) => {
    await tx
      .update(payments)
      .set({ amountRefundReserved: 1000 })
      .where(eq(payments.id, payment_id));
    response = create({ payment_id, reason: "Rest" });
    // It has to wait for this transaction, and may not answer with the old amount.
    await expect
      .poll(async () => {
        const { rows } = await api.core.db.execute(
          sql`SELECT 1 FROM pg_locks WHERE NOT granted`,
        );
        return rows.length;
      })
      .toBeGreaterThan(0);
  });
  const answer = await response;
  expect(answer?.status).toBe(201);
  expect(answer && (await readJson(answer)).amount).toBe(3500);
});

it("makes one refund from the same request sent ten times at once", async () => {
  const payment_id = await paid();
  const body = { payment_id, amount: 1000, reason: "Damaged" };
  const key = nextKey();
  const responses = await Promise.all(
    Array.from({ length: 10 }, () => create(body, key)),
  );
  expect(new Set(responses.map((response) => response.status))).toEqual(
    new Set([201]),
  );
  const ids = await Promise.all(
    responses.map(async (response) => (await readJson(response)).id),
  );
  expect(new Set(ids).size).toBe(1);
  expect(
    responses.filter((r) => r.headers.get("idempotent-replayed") === null),
  ).toHaveLength(1);
  expect(await refundsOf(payment_id)).toHaveLength(1);
  expect(await reserved(payment_id)).toBe(1000);

  const other = await create({ ...body, amount: 2000 }, key);
  expect(other.status).toBe(422);
  expect((await readJson(other)).error.code).toBe("idempotency_key_reused");
});

it("only refunds a payment that succeeded, and its key can be used again", async () => {
  const payment = await createTestPayment(api.core);
  const key = nextKey();
  const body = { payment_id: payment.id, reason: "Damaged" };
  for (const amount of [undefined, 1000]) {
    const response = await create({ ...body, amount }, key);
    expect(response.status).toBe(409);
    expect((await readJson(response)).error.code).toBe(
      "payment_not_refundable",
    );
  }
  expect(await reserved(payment.id)).toBe(0);
  expect(
    await api.core.db.$count(idempotencyKeys, eq(idempotencyKeys.key, key)),
  ).toBe(0);
});

it("reserves nothing when the job can't be saved", async () => {
  const payment_id = await paid();
  vi.spyOn(api.core.jobs, "send").mockRejectedValueOnce(new Error("down"));
  const response = await create({ payment_id, reason: "Damaged" });
  expect(response.status).toBe(500);
  expect(await reserved(payment_id)).toBe(0);
  expect(await refundsOf(payment_id)).toEqual([]);
});

it("returns 404 for a payment or refund that doesn't exist", async () => {
  const responses = [
    await create({ payment_id: "pay_unknown", amount: 1, reason: "x" }),
    await create({ payment_id: "pay_unknown", reason: "x" }),
    await api.send("GET", "/v1/refunds/ref_unknown"),
  ];
  for (const response of responses) {
    expect(response.status).toBe(404);
    expect((await readJson(response)).error.code).toBe("not_found");
  }
});

it("refuses a request that isn't valid, and reserves nothing", async () => {
  const payment_id = await paid();
  const body = { payment_id, amount: 1000, reason: "Damaged" };
  for (const change of [
    { amount: 0 },
    { amount: -1 },
    { amount: 10.5 },
    { amount: "1000" },
    // Only a missing amount means "everything". This could be a mistake.
    { amount: null },
    { reason: undefined },
    { reason: "" },
    { reason: "x".repeat(501) },
    { payment_id: undefined },
    // Fields that only Fairback may set.
    { status: "succeeded" },
    { created_by: "agent" },
    { attempt: 2 },
  ]) {
    const response = await create({ ...body, ...change });
    expect([change, response.status]).toEqual([change, 400]);
  }
  const noKey = await api.send("POST", "/v1/refunds", body);
  expect((await readJson(noKey)).error.code).toBe("idempotency_key_required");
  expect(await reserved(payment_id)).toBe(0);
});
