import {
  idempotencyKeys,
  payments,
  refunds,
  timelineEvents,
} from "@workspace/db";
import { count, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestApi, readJson, type TestApi } from "./testing";

let api: TestApi;
beforeAll(async () => {
  api = await createTestApi();
});
afterAll(() => api.close());

const body = {
  amount: 4500,
  currency: "USD",
  customer_id: "cust-88",
  description: "Order 1042",
  success_url: "https://shop.example/thanks",
  cancel_url: "https://shop.example/cart",
  metadata: { cart: "7" },
};
let keys = 0;
const nextKey = () => `test-${++keys}`;
const create = (change: object = {}, key = nextKey()) =>
  api.send(
    "POST",
    "/v1/payments",
    { ...body, ...change },
    { "idempotency-key": key },
  );
const countRows = async (table: typeof payments | typeof idempotencyKeys) =>
  (await api.core.db.select({ total: count() }).from(table))[0]?.total;

describe("POST /v1/payments", () => {
  it("T1: the same request sent 20 times at once makes one payment and one session", async () => {
    const before = await countRows(payments);
    const responses = await Promise.all(
      Array.from({ length: 20 }, () => create({}, "same-key")),
    );
    const results = await Promise.all(
      responses.map(async (response) => ({
        status: response.status,
        replayed: response.headers.get("idempotent-replayed"),
        id: (await readJson(response)).id,
      })),
    );
    expect(new Set(results.map((result) => result.id)).size).toBe(1);
    expect(results.filter((result) => result.replayed === null)).toHaveLength(
      1,
    );
    expect(results.every((r) => [201, 202].includes(r.status))).toBe(true);
    expect(await countRows(payments)).toBe((before ?? 0) + 1);
    const id = results[0]?.id;
    expect(api.fake.calls.filter((c) => c.paymentId === id)).toHaveLength(1);
    expect(api.fake.sessions.size).toBe(1);
  });

  it("T2: the same key with a different body returns 422 and changes nothing", async () => {
    const key = nextKey();
    const first = await readJson(await create({}, key));
    const before = await countRows(payments);
    const second = await create({ amount: 9900 }, key);
    expect(second.status).toBe(422);
    expect((await readJson(second)).error.code).toBe("idempotency_key_reused");
    expect(await countRows(payments)).toBe(before);
    expect(
      await readJson(await api.send("GET", `/v1/payments/${first.id}`)),
    ).toMatchObject({ amount: 4500 });
  });

  it("T4: a new, unpaid checkout is pending, never succeeded", async () => {
    const response = await create();
    expect(response.status).toBe(201);
    const payment = await readJson(response);
    expect(payment).toEqual({
      id: expect.stringMatching(/^pay_[0-9a-f]{32}$/),
      status: "pending",
      provider: "fake",
      amount: 4500,
      amount_refunded: 0,
      currency: "USD",
      order_id: null,
      checkout_url: expect.stringMatching(/^https:/),
      expires_at: expect.any(String),
      created_at: expect.any(String),
    });
    const hour =
      Date.parse(payment.expires_at) - Date.parse(payment.created_at);
    expect(Math.abs(hour - 3_600_000)).toBeLessThan(1_000);
    const [row] = await api.core.db
      .select()
      .from(payments)
      .where(eq(payments.id, payment.id));
    expect(row).toMatchObject({ status: "pending", succeededAt: null });
  });

  it("keeps the API key's ID in the timeline", async () => {
    const { id } = await readJson(await create());
    const events = await api.core.db
      .select()
      .from(timelineEvents)
      .where(eq(timelineEvents.paymentId, id))
      .orderBy(timelineEvents.id);
    expect(events).toMatchObject([
      {
        type: "payment.created",
        actor: "api",
        data: { api_key_id: api.apiKeyId },
      },
      { type: "payment.pending", actor: "api" },
    ]);
  });

  it.each([
    "timeout_before",
    "timeout_after",
  ] as const)("returns 202 without a link after a %s, and a repeat reads the same payment", async (fault) => {
    const key = nextKey();
    api.fake.failNext(fault);
    const response = await create({}, key);
    expect(response.status).toBe(202);
    const payment = await readJson(response);
    expect(payment).toMatchObject({ status: "created", checkout_url: null });

    const repeat = await create({}, key);
    expect(repeat.status).toBe(202);
    expect(repeat.headers.get("idempotent-replayed")).toBe("true");
    expect(await readJson(repeat)).toEqual(payment);
  });

  it("returns 422 when the provider refuses, also for a repeat, and saves it as failed", async () => {
    const key = nextKey();
    const response = await create({ amount: 1 }, key);
    expect(response.status).toBe(422);
    expect(response.headers.get("idempotent-replayed")).toBe(null);
    const { error } = await readJson(response);
    expect(error.code).toBe("provider_rejected");

    const repeat = await create({ amount: 1 }, key);
    expect(repeat.status).toBe(422);
    expect(repeat.headers.get("idempotent-replayed")).toBe("true");
    expect((await readJson(repeat)).error).toMatchObject({
      code: "provider_rejected",
      message: error.message,
    });

    const [row] = await api.core.db
      .select()
      .from(payments)
      .innerJoin(idempotencyKeys, eq(idempotencyKeys.resourceId, payments.id))
      .where(eq(idempotencyKeys.key, key));
    expect(row?.payments).toMatchObject({
      status: "failed",
      failureCode: "amount_too_small",
    });
  });

  it("returns the payment for a repeat when it failed after the customer had a link", async () => {
    const key = nextKey();
    const { id } = await readJson(await create({}, key));
    await api.core.db
      .update(payments)
      .set({ status: "failed" })
      .where(eq(payments.id, id));
    const repeat = await create({}, key);
    expect(repeat.status).toBe(201);
    expect(await readJson(repeat)).toMatchObject({ id, status: "failed" });
  });

  it("keeps the payment for a later try when our provider key is wrong, and logs an error", async () => {
    api.fake.failNext("bad_key");
    const response = await create();
    expect(response.status).toBe(202);
    const { id, status } = await readJson(response);
    expect(status).toBe("created");
    const lines = api.logs.map((line) => JSON.parse(line));
    expect(lines).toContainEqual(
      expect.objectContaining({
        level: 50,
        payment_id: id,
        err: expect.objectContaining({ type: "ProviderSetupError" }),
      }),
    );
  });

  it("needs an Idempotency-Key of at most 255 characters", async () => {
    const missing = await api.send("POST", "/v1/payments", body);
    expect(missing.status).toBe(400);
    expect((await readJson(missing)).error.code).toBe(
      "idempotency_key_required",
    );
    const long = await create({}, "k".repeat(256));
    expect(long.status).toBe(400);
    expect((await readJson(long)).error.code).toBe("invalid_request");
  });

  it("saves nothing for a request that fails validation, so its key still works", async () => {
    const before = [
      await countRows(payments),
      await countRows(idempotencyKeys),
    ];
    const key = nextKey();
    const bad: object[] = [
      { amount: 0 },
      { amount: -1 },
      { amount: 10.5 },
      { amount: "4500" },
      { amount: null },
      { amount: 2 ** 53 },
      { currency: "IDR" },
      { currency: "usd" },
      { order_id: "order-that-does-not-exist" },
      { success_url: "http://shop.example/thanks" },
      { success_url: "javascript:alert(1)" },
      { cancel_url: "not a url" },
      { cancel_url: undefined },
      { description: "x".repeat(501) },
      { description: "a\u0000b" },
      { metadata: { note: "a\u0000b" } },
      { metadata: { note: "\ud800" } },
      { metadata: [] },
      // Fields that only Fairback may set.
      { status: "succeeded" },
      { amount_refund_reserved: 1 },
      { provider: "fake" },
    ];
    for (const change of bad) {
      const response = await create(change, key);
      const { error } = await readJson(response);
      expect([change, response.status, error.code]).toEqual([
        change,
        400,
        "invalid_request",
      ]);
      expect(error.request_id).toMatch(/^req_/);
    }
    expect([
      await countRows(payments),
      await countRows(idempotencyKeys),
    ]).toEqual(before);
    expect((await create({}, key)).status).toBe(201);
  });

  it("refuses broken JSON, a missing body, another content type and a body over 100 KB", async () => {
    const headers = () => ({ "idempotency-key": nextKey() });
    const responses = await Promise.all([
      api.send("POST", "/v1/payments", "{", headers()),
      api.send("POST", "/v1/payments", undefined, headers()),
      api.send("POST", "/v1/payments", JSON.stringify(body), {
        ...headers(),
        "content-type": "text/plain",
      }),
      create({ metadata: { note: "x".repeat(100 * 1024) } }),
    ]);
    for (const response of responses) {
      expect(response.status).toBe(400);
      expect((await readJson(response)).error.code).toBe("invalid_request");
    }
  });

  it("accepts localhost return pages in development only", async () => {
    const local = { success_url: "http://localhost:3000/thanks" };
    expect((await create(local)).status).toBe(201);
    vi.stubEnv("NODE_ENV", "production");
    expect((await create(local)).status).toBe(400);
    vi.unstubAllEnvs();
  });
});

describe("reading payments", () => {
  it("returns 404 for an unknown payment", async () => {
    const response = await api.send("GET", "/v1/payments/pay_unknown");
    expect(response.status).toBe(404);
    expect((await readJson(response)).error.code).toBe("not_found");
  });

  it("refuses an ID that can't be saved", async () => {
    for (const id of ["%00", "x".repeat(256)]) {
      const response = await api.send("GET", `/v1/payments/${id}`);
      expect(response.status).toBe(400);
      expect((await readJson(response)).error.code).toBe("invalid_request");
    }
  });

  it("counts only this payment's succeeded refunds in amount_refunded", async () => {
    const { id } = await readJson(await create());
    const { id: other } = await readJson(await create());
    const refund = (paymentId: string, status: "succeeded" | "pending") => ({
      id: `ref_${nextKey()}`,
      paymentId,
      status,
      amount: 1000,
      currency: "USD",
      reason: "test",
      createdBy: "test",
    });
    await api.core.db
      .insert(refunds)
      .values([
        refund(id, "succeeded"),
        refund(id, "succeeded"),
        refund(id, "pending"),
        refund(other, "succeeded"),
      ]);
    const read = await readJson(await api.send("GET", `/v1/payments/${id}`));
    expect(read.amount_refunded).toBe(2000);
    const list = await readJson(
      await api.send("GET", "/v1/payments?limit=100"),
    );
    expect(
      list.data.find((payment: { id: string }) => payment.id === id),
    ).toEqual(read);
  });

  it("lists every payment once, newest first, also when many share one time", async () => {
    // Microseconds apart or equal: a JavaScript date can't tell these apart.
    await api.core.db.execute(sql`
      UPDATE payments SET created_at = now() - interval '1 hour'
        + (hashtext(id) % 3) * interval '1 microsecond'`);
    const expected = await api.core.db
      .select({ id: payments.id })
      .from(payments)
      .orderBy(sql`created_at DESC, id DESC`);
    expect(expected.length).toBeGreaterThan(5);

    const seen: string[] = [];
    let cursor: string | null = "";
    while (cursor !== null) {
      const page: { data: { id: string }[]; next_cursor: string | null } =
        await readJson(
          await api.send(
            "GET",
            `/v1/payments?limit=2${cursor && `&cursor=${cursor}`}`,
          ),
        );
      expect(page.data.length).toBeLessThanOrEqual(2);
      seen.push(...page.data.map((payment) => payment.id));
      cursor = page.next_cursor;
    }
    expect(seen).toEqual(expected.map((payment) => payment.id));
  });

  it("filters by status, and refuses a wrong status, limit or cursor", async () => {
    const failed = await readJson(
      await api.send("GET", "/v1/payments?status=failed"),
    );
    expect(failed.data.length).toBeGreaterThan(0);
    for (const payment of failed.data) expect(payment.status).toBe("failed");
    for (const query of [
      "status=paid",
      "limit=0",
      "limit=101",
      "limit=x",
      "cursor=pay_unknown",
    ]) {
      const response = await api.send("GET", `/v1/payments?${query}`);
      expect([query, response.status]).toEqual([query, 400]);
    }
  });
});
