import { createTestDb } from "@workspace/db/testing";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createJobs } from "./jobs";
import { createTestCore, type TestCore } from "./testing";

let test: TestCore;
beforeAll(async () => {
  test = await createTestCore();
});
afterAll(() => test.close());

const queued = async (paymentId: string) => {
  const { rows } = await test.core.db.execute(sql`
    SELECT retry_limit, extract(epoch FROM start_after - created_on)::int AS delay
      FROM pgboss.job WHERE data->>'payment_id' = ${paymentId}`);
  return rows;
};

describe("jobs", () => {
  it("saves a job in the caller's transaction", async () => {
    const { db, jobs } = test.core;
    await db.transaction((tx) =>
      jobs.send(
        tx,
        "payment.ensure-session",
        { payment_id: "pay_saved" },
        { delaySeconds: 30 },
      ),
    );
    expect(await queued("pay_saved")).toEqual([{ retry_limit: 5, delay: 30 }]);
  });

  it("saves no job when the transaction fails", async () => {
    const { db, jobs } = test.core;
    await expect(
      db.transaction(async (tx) => {
        await jobs.send(tx, "payment.ensure-session", {
          payment_id: "pay_undone",
        });
        throw new Error("stop");
      }),
    ).rejects.toThrow("stop");
    expect(await queued("pay_undone")).toEqual([]);
  });

  it("can start in several processes at once, on an empty database", async () => {
    // Not createTestCore(), because that already creates the queue's tables.
    const { db, url, close } = await createTestDb();
    const queueTables = () =>
      db.execute(sql`SELECT 1 FROM pg_namespace WHERE nspname = 'pgboss'`);
    expect((await queueTables()).rows).toHaveLength(0);

    const { logger } = test.core;
    const all = Array.from({ length: 3 }, () =>
      createJobs({ databaseUrl: url, logger }),
    );
    await Promise.all(all.map((jobs) => jobs.start()));
    expect((await queueTables()).rows).toHaveLength(1);
    await Promise.all(all.map((jobs) => jobs.stop()));
    await close();
  });

  it("logs an error with the payment ID when a job runs out of retries", async () => {
    const { db, jobs, logger } = test.core;
    await db.transaction((tx) =>
      jobs.send(tx, "payment.ensure-session", { payment_id: "pay_dead" }),
    );
    // Skips the waiting time between tries.
    await db.execute(
      sql`UPDATE pgboss.job SET retry_limit = 0 WHERE data->>'payment_id' = 'pay_dead'`,
    );
    const worker = createJobs({
      databaseUrl: test.url,
      logger,
      worker: true,
      pollSeconds: 0.5,
    });
    await worker.start();
    await worker.work({
      "payment.ensure-session": async () => {
        throw new Error("Stripe is down");
      },
    });
    await expect
      .poll(() => test.logs.map((line) => JSON.parse(line)), {
        timeout: 15_000,
      })
      .toContainEqual(
        expect.objectContaining({
          level: 50,
          queue: "payment.ensure-session",
          payment_id: "pay_dead",
        }),
      );
    await worker.stop();
  }, 25_000);
});
