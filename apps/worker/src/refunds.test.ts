import { createJobs, type Jobs } from "@workspace/core";
import {
  createTestCore,
  createTestRefund,
  type TestCore,
} from "@workspace/core/testing";
import { payments, refunds } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { createDeadHandlers, createHandlers } from "./handlers";
import { noAgent, noEmails } from "./testing";

let test: TestCore;
let worker: Jobs;
beforeAll(async () => {
  test = await createTestCore();
  worker = createJobs({
    databaseUrl: test.url,
    logger: test.core.logger,
    worker: true,
    pollSeconds: 0.5,
  });
  await worker.start();
  await worker.work(
    createHandlers(test.core, noEmails, noAgent),
    createDeadHandlers(test.core),
  );
});
afterAll(async () => {
  await worker.stop();
  await test.close();
});

afterEach(() => test.fake.down.clear());

const read = async (id: string) => {
  const [row] = await test.core.db
    .select({ refund: refunds, reserved: payments.amountRefundReserved })
    .from(refunds)
    .innerJoin(payments, eq(payments.id, refunds.paymentId))
    .where(eq(refunds.id, id));
  return { ...row?.refund, reserved: row?.reserved };
};
const callsFor = (id: string) =>
  test.fake.refundCalls.filter((call) => call.refundId === id);
/** Skips the waiting time before the next try. */
const skipWait = async (id: string) => {
  await test.core.db
    .update(refunds)
    .set({ updatedAt: sql`now() - interval '2 minutes'` })
    .where(eq(refunds.id, id));
  await test.core.db.execute(sql`
    UPDATE pgboss.job SET start_after = now()
     WHERE name = 'refund.execute' AND state = 'retry'
       AND data->>'refund_id' = ${id}`);
};
const readSoon = (id: string) => async () => {
  await skipWait(id);
  return read(id);
};

it("sends a new refund", async () => {
  const { id } = await createTestRefund(test);
  await expect
    .poll(() => read(id), { timeout: 10_000 })
    .toMatchObject({ status: "succeeded", reserved: 1000 });
  expect(callsFor(id)).toHaveLength(1);
}, 20_000);

it("waits at least 60 seconds after a timeout, then finds the refund", async () => {
  test.fake.failNextRefund("timeout_after");
  const { id } = await createTestRefund(test);
  const retry = async () => {
    const { rows } = await test.core.db.execute<{ wait: number }>(sql`
      SELECT extract(epoch FROM start_after - now())::float AS wait
        FROM pgboss.job
       WHERE name = 'refund.execute' AND state = 'retry'
         AND data->>'refund_id' = ${id}`);
    return rows[0]?.wait ?? 0;
  };
  // A few seconds have passed since the job failed.
  await expect.poll(retry, { timeout: 10_000 }).toBeGreaterThan(55);
  expect((await read(id)).status).toBe("processing");

  await expect
    .poll(readSoon(id), { timeout: 15_000, interval: 500 })
    .toMatchObject({ status: "succeeded", reserved: 1000 });
  expect(callsFor(id)).toHaveLength(1);
}, 40_000);

it("asks a person after 5 calls without an answer, and a last look", async () => {
  test.fake.down.add("createRefund");
  const { id } = await createTestRefund(test);
  await expect
    .poll(readSoon(id), { timeout: 30_000, interval: 500 })
    .toMatchObject({ status: "needs_review", reserved: 1000, attempt: 1 });
  const calls = callsFor(id);
  expect(calls).toHaveLength(5);
  expect(new Set(calls.map((call) => call.attempt))).toEqual(new Set([1]));
  expect(test.logs.map((line) => JSON.parse(line))).toContainEqual(
    expect.objectContaining({ level: 50, refund_id: id }),
  );
}, 45_000);

it("asks a person when the provider can't even be asked", async () => {
  test.fake.down.add("createRefund").add("findRefund");
  const { id } = await createTestRefund(test);
  await expect
    .poll(readSoon(id), { timeout: 30_000, interval: 500 })
    .toMatchObject({ status: "needs_review", reserved: 1000 });
  // Without a look there is no second call.
  expect(callsFor(id)).toHaveLength(1);
}, 45_000);
