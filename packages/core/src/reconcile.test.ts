import {
  apiKeys,
  idempotencyKeys,
  payments,
  rateLimits,
  timelineEvents,
} from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { cleanup } from "./cleanup";
import { failWithoutCheckout, throwIfNoCheckout } from "./payments";
import { ProviderSetupError, ProviderUnclearError } from "./providers";
import { reconcile } from "./reconcile";
import { createTestCore, createTestPayment, type TestCore } from "./testing";

let test: TestCore;
beforeAll(async () => {
  test = await createTestCore();
});
afterAll(() => test.close());
beforeEach(async () => {
  vi.restoreAllMocks();
  test.logs.length = 0;
  await test.core.db.delete(timelineEvents);
  await test.core.db.delete(payments);
});

const makeOlder = (id: string, minutes: number) =>
  test.core.db
    .update(payments)
    .set({ createdAt: sql`now() - ${minutes} * interval '1 minute'` })
    .where(eq(payments.id, id));
const oldPayment = async (minutes: number) => {
  const payment = await createTestPayment(test.core);
  await makeOlder(payment.id, minutes);
  return { id: payment.id, sessionId: payment.providerSessionId ?? "" };
};
const withoutCheckout = (minutes: number) => {
  // The call never arrived. Otherwise the new age would make the repeated call a different one.
  test.fake.failNext("timeout_before");
  return oldPayment(minutes);
};
const read = async (id: string) => {
  const [row] = await test.core.db
    .select()
    .from(payments)
    .where(eq(payments.id, id));
  if (!row) throw new Error(`No payment ${id}`);
  return row;
};
const lastEvent = async (id: string) => {
  const rows = await test.core.db
    .select()
    .from(timelineEvents)
    .where(eq(timelineEvents.paymentId, id))
    .orderBy(timelineEvents.id);
  const last = rows.at(-1);
  return `${last?.type} by ${last?.actor}`;
};

it("applies the provider's answer to payments that are open for over 15 minutes", async () => {
  const paid = await oldPayment(16);
  const expired = await oldPayment(61);
  const open = await oldPayment(16);
  const young = await oldPayment(14);
  test.fake.settle(paid.sessionId, "succeeded");
  test.fake.settle(expired.sessionId, "expired");
  test.fake.settle(young.sessionId, "succeeded");

  await reconcile(test.core);
  expect((await read(paid.id)).status).toBe("succeeded");
  expect(await lastEvent(paid.id)).toBe("payment.succeeded by reconcile");
  expect((await read(expired.id)).status).toBe("expired");
  expect((await read(open.id)).status).toBe("pending");
  expect((await read(young.id)).status).toBe("pending");
});

it("makes a missing checkout again up to 25 minutes, and then gives up", async () => {
  const saved = await withoutCheckout(24);
  const givenUp = await withoutCheckout(26);
  const calls = test.fake.calls.length;

  await reconcile(test.core);
  expect(await read(saved.id)).toMatchObject({
    status: "pending",
    checkoutUrl: expect.stringMatching(/^https:/),
  });
  expect(await lastEvent(saved.id)).toBe("payment.pending by reconcile");

  const failed = await read(givenUp.id);
  expect(failed).toMatchObject({
    status: "failed",
    failureCode: "no_checkout_page",
    checkoutUrl: null,
  });
  expect(await lastEvent(givenUp.id)).toBe("payment.failed by reconcile");
  expect(test.fake.calls).toHaveLength(calls + 1);
  // A repeated request must not look like a success.
  expect(() => throwIfNoCheckout({ ...failed, amountRefunded: 0 })).toThrow(
    "no_checkout_page",
  );
});

it("never fails a payment that got its checkout page in the meantime", async () => {
  const payment = await createTestPayment(test.core);
  await failWithoutCheckout(test.core, payment.id);
  expect(await read(payment.id)).toMatchObject({
    status: "pending",
    failureCode: null,
  });
  expect(await lastEvent(payment.id)).toBe("payment.pending by api");
});

it("goes on when one payment can't be checked, and logs it", async () => {
  const slow = await oldPayment(20);
  const badKey = await oldPayment(20);
  const paid = await oldPayment(20);
  test.fake.settle(paid.sessionId, "succeeded");
  const { getPayment } = test.fake;
  vi.spyOn(test.core.providers.get("fake"), "getPayment").mockImplementation(
    async (sessionId) => {
      if (sessionId === slow.sessionId)
        throw new ProviderUnclearError("timeout");
      if (sessionId === badKey.sessionId) throw new ProviderSetupError("key");
      return getPayment(sessionId);
    },
  );

  await reconcile(test.core);
  expect((await read(paid.id)).status).toBe("succeeded");
  expect((await read(slow.id)).status).toBe("pending");
  const lines = test.logs.map((line) => JSON.parse(line));
  expect(lines).toContainEqual(
    expect.objectContaining({ level: 40, payment_id: slow.id }),
  );
  expect(lines).toContainEqual(
    expect.objectContaining({ level: 50, payment_id: badKey.id }),
  );
});

it("checks at most 100 payments in one run", async () => {
  const { id } = await oldPayment(20);
  const { createdAt, ...row } = await read(id);
  await test.core.db.insert(payments).values(
    Array.from({ length: 119 }, (_, i) => ({
      ...row,
      id: `pay_copy_${i}`,
      providerSessionId: `cs_copy_${i}`,
      createdAt,
    })),
  );
  const getPayment = vi
    .spyOn(test.core.providers.get("fake"), "getPayment")
    .mockRejectedValue(new ProviderUnclearError("timeout"));
  await reconcile(test.core);
  expect(getPayment).toHaveBeenCalledTimes(100);
});

it("cleans up old idempotency keys and request counts, and nothing newer", async () => {
  const { db } = test.core;
  const ago = (time: string) => sql`now() - ${time}::interval`;
  await db.insert(apiKeys).values({
    id: "key_1",
    name: "test",
    keyHash: "hash",
    lastFour: "abcd",
  });
  await db.delete(idempotencyKeys);
  await db.insert(idempotencyKeys).values(
    ["29 days", "31 days"].map((age) => ({
      key: age,
      requestHash: "hash",
      resourceId: "pay_1",
      createdAt: ago(age),
    })),
  );
  await db.insert(rateLimits).values(
    ["1 minute", "2 days"].map((age, count) => ({
      apiKeyId: "key_1",
      windowStart: ago(age),
      count,
    })),
  );

  await cleanup(test.core);
  const keys = await db.select().from(idempotencyKeys);
  expect(keys.map((row) => row.key)).toEqual(["29 days"]);
  const counts = await db.select().from(rateLimits);
  expect(counts.map((row) => row.count)).toEqual([0]);
});
