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

  it("takes waiting jobs at once, without a pause between them", async () => {
    const { db, jobs, logger } = test.core;
    const ids = Array.from({ length: 10 }, (_, i) => `pay_waiting_${i}`);
    await db.transaction(async (tx) => {
      for (const payment_id of ids) {
        await jobs.send(tx, "payment.ensure-session", { payment_id });
      }
    });
    const worker = createJobs({ databaseUrl: test.url, logger, worker: true });
    await worker.start();
    const done: string[] = [];
    await worker.work({
      "payment.ensure-session": async ({ payment_id }) => {
        done.push(payment_id);
      },
    });
    // With a pause of 2 seconds after each job, this would take 18 seconds.
    await expect.poll(() => [...done].sort(), { timeout: 8_000 }).toEqual(ids);
    await worker.stop();
  }, 25_000);

  it("soon forgets the link in a password email, whether it was sent or not", async () => {
    const { db, jobs, logger } = test.core;
    await db.transaction(async (tx) => {
      for (const user_id of ["user_sent", "user_failed"]) {
        await jobs.send(tx, "email.send", { user_id, link: "a-secret-link" });
      }
      await jobs.send(tx, "payment.ensure-session", { payment_id: "pay_kept" });
    });
    // Skips the waiting time between tries.
    await db.execute(
      sql`UPDATE pgboss.job SET retry_limit = 0 WHERE name = 'email.send'`,
    );
    const worker = createJobs({
      databaseUrl: test.url,
      logger,
      worker: true,
      pollSeconds: 0.5,
      sweepSeconds: 1,
    });
    await worker.start();
    const tried: string[] = [];
    await worker.work({
      "email.send": async ({ user_id }) => {
        tried.push(user_id);
        if (user_id === "user_failed") throw new Error("Resend is down");
      },
      "payment.ensure-session": async () => {},
    });
    const finished = async () => {
      // As if every finished job was done two minutes ago.
      await db.execute(sql`
        UPDATE pgboss.job SET completed_on = now() - interval '2 minutes'
         WHERE completed_on IS NOT NULL`);
      const { rows } = await db.execute(sql`
        SELECT name, state FROM pgboss.job
         WHERE data->>'link' IS NOT NULL OR data->>'payment_id' = 'pay_kept'`);
      return rows;
    };
    await expect
      .poll(finished, { timeout: 15_000, interval: 500 })
      .toEqual([{ name: "payment.ensure-session", state: "completed" }]);
    expect(tried.sort()).toEqual(["user_failed", "user_sent"]);
    await worker.stop();
  }, 25_000);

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
