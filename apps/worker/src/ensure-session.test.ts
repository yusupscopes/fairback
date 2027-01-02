import { spawn } from "node:child_process";
import { once } from "node:events";
import { createJobs } from "@workspace/core";
import { createTestCore, type TestCore } from "@workspace/core/testing";
import { payments, timelineEvents } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createHandlers } from "./handlers";
import { noAgent, noEmails } from "./testing";

let test: TestCore;
beforeAll(async () => {
  test = await createTestCore();
});
afterAll(() => test.close());

const readPayment = async (id: string) => {
  const [row] = await test.core.db
    .select()
    .from(payments)
    .where(eq(payments.id, id));
  return row;
};

it("T3: a killed process leaves a payment that the job finishes with the same values", async () => {
  const child = spawn(
    process.execPath,
    ["--import", "tsx", `${import.meta.dirname}/crash.fixture.ts`],
    {
      cwd: import.meta.dirname,
      env: { ...process.env, DATABASE_URL: test.url },
      stdio: ["ignore", "pipe", "inherit"],
    },
  );
  const exited = once(child, "exit");
  const [line] = await once(child.stdout, "data");
  child.kill("SIGKILL");
  expect((await exited)[1]).toBe("SIGKILL");

  const firstCall = JSON.parse(String(line));
  const id = firstCall.paymentId;
  expect(await readPayment(id)).toMatchObject({
    status: "created",
    checkoutUrl: null,
  });

  // The job waits 30 seconds. Move it forward instead of waiting.
  const { rows } = await test.core.db.execute(sql`
    UPDATE pgboss.job SET start_after = now()
     WHERE data->>'payment_id' = ${id} AND start_after > now() + interval '15 seconds'
    RETURNING id`);
  expect(rows).toHaveLength(1);

  const worker = createJobs({
    databaseUrl: test.url,
    logger: test.core.logger,
    worker: true,
    pollSeconds: 0.5,
  });
  try {
    await worker.start();
    await worker.work(createHandlers(test.core, noEmails, noAgent));
    await expect
      .poll(async () => (await readPayment(id))?.status, { timeout: 10_000 })
      .toBe("pending");
  } finally {
    await worker.stop();
  }

  expect(test.fake.calls).toHaveLength(1);
  expect(JSON.parse(JSON.stringify(test.fake.calls[0]))).toEqual(firstCall);
  expect((await readPayment(id))?.checkoutUrl).toMatch(/^https:/);
  const events = await test.core.db
    .select()
    .from(timelineEvents)
    .where(eq(timelineEvents.paymentId, id))
    .orderBy(timelineEvents.id);
  expect(events.map((event) => event.type)).toEqual([
    "payment.created",
    "payment.pending",
  ]);

  // Running the job again changes nothing and doesn't call the provider.
  await createHandlers(test.core, noEmails, noAgent)["payment.ensure-session"](
    { payment_id: id },
    { isLastTry: false },
  );
  expect(test.fake.calls).toHaveLength(1);
}, 40_000);
