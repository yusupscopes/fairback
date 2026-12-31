import { payments, refunds, timelineEvents } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import {
  ProviderRejectedError,
  ProviderSetupError,
  ProviderUnclearError,
} from "./providers";
import {
  checkRefund,
  executeRefund,
  giveUpRefund,
  markRefundFailed,
  retryRefund,
  syncRefundById,
} from "./refunds";
import {
  createPaidPayment,
  createTestCore,
  createTestRefund,
  type TestCore,
} from "./testing";

let test: TestCore;
beforeAll(async () => {
  test = await createTestCore();
});
afterAll(() => test.close());
beforeEach(async () => {
  vi.restoreAllMocks();
  test.logs.length = 0;
  test.fake.refundCalls.length = 0;
  await test.core.db.execute(
    sql`DELETE FROM pgboss.job WHERE name = 'refund.execute'`,
  );
});

const read = async (id: string) => {
  const [row] = await test.core.db
    .select()
    .from(refunds)
    .where(eq(refunds.id, id));
  if (!row) throw new Error(`No refund ${id}`);
  return row;
};
const reserved = async (paymentId: string) => {
  const [row] = await test.core.db
    .select()
    .from(payments)
    .where(eq(payments.id, paymentId));
  return row?.amountRefundReserved;
};
const timeline = async (id: string) => {
  const rows = await test.core.db
    .select()
    .from(timelineEvents)
    .where(eq(timelineEvents.refundId, id))
    .orderBy(timelineEvents.id);
  return rows.map((row) => `${row.type} by ${row.actor}`);
};
const queued = async (id: string) => {
  const { rows } = await test.core.db.execute(sql`
    SELECT 1 FROM pgboss.job
     WHERE name = 'refund.execute' AND data->>'refund_id' = ${id}`);
  return rows.length;
};
const loggedErrors = () =>
  test.logs.map((line) => JSON.parse(line)).filter((line) => line.level === 50);

/** Moves the last call, and the first one with this key, into the past. */
const letTimePass = (id: string, time: string) =>
  test.core.db
    .update(refunds)
    .set({
      callStartedAt: sql`${refunds.callStartedAt} - ${time}::interval`,
      updatedAt: sql`${refunds.updatedAt} - ${time}::interval`,
    })
    .where(eq(refunds.id, id));

/** Sends a refund, and the provider gives no clear answer. */
async function sendWithoutAnswer(
  fault: "timeout_before" | "timeout_after",
  id?: string,
) {
  const refund = id ? { id } : await createTestRefund(test);
  test.fake.failNextRefund(fault);
  await expect(executeRefund(test.core, refund.id)).rejects.toThrow(
    ProviderUnclearError,
  );
  return read(refund.id);
}
/** A refund that a person has to look at. Nothing touched it for an hour. */
async function refundInReview(fault: "timeout_before" | "timeout_after") {
  const { id } = await sendWithoutAnswer(fault);
  await giveUpRefund(test.core, id);
  await letTimePass(id, "1 hour");
  expect((await read(id)).status).toBe("needs_review");
  test.logs.length = 0;
  return read(id);
}
const madeAtProvider = (id: string) =>
  [...test.fake.refunds.values()].filter((refund) => refund.refundId === id);

it("T8: sends the provider's payment ID, and saves before it calls", async () => {
  const payment = await createPaidPayment(test);
  const { id } = await createTestRefund(test, { paymentId: payment.id });
  const { createRefund } = test.fake;
  let duringCall: Awaited<ReturnType<typeof read>> | undefined;
  vi.spyOn(
    test.core.providers.get("fake"),
    "createRefund",
  ).mockImplementationOnce(async (input) => {
    // Another connection can already see it, so it was committed.
    duringCall = await read(id);
    return createRefund(input);
  });

  await executeRefund(test.core, id);
  expect(test.fake.refundCalls).toEqual([
    {
      refundId: id,
      attempt: 1,
      paymentId: payment.providerPaymentId,
      amount: 1000,
    },
  ]);
  expect(payment.providerPaymentId).toMatch(/^pi_/);
  expect(duringCall).toMatchObject({
    status: "processing",
    callStartedAt: expect.any(Date),
  });
  expect(await read(id)).toMatchObject({
    status: "succeeded",
    providerRefundId: expect.stringMatching(/^re_/),
  });
  expect(await timeline(id)).toEqual([
    "refund.created by api",
    "refund.processing by api",
    "refund.succeeded by api",
  ]);

  // Doing the job again changes nothing.
  await executeRefund(test.core, id);
  expect(test.fake.refundCalls).toHaveLength(1);
});

it("sends a refund once when many jobs start at the same moment", async () => {
  const { db } = test.core;
  const { id } = await createTestRefund(test);
  let jobs: Promise<void>[] = [];
  await db.transaction(async (tx) => {
    // Holds the refund until every job has read it and wants to start the call.
    await tx.select().from(refunds).where(eq(refunds.id, id)).for("update");
    jobs = Array.from({ length: 5 }, () => executeRefund(test.core, id));
    await expect
      .poll(async () => {
        const { rows } = await db.execute(
          sql`SELECT 1 FROM pg_locks WHERE NOT granted`,
        );
        return rows.length;
      })
      .toBe(5);
  });
  await Promise.all(jobs);
  expect(test.fake.refundCalls).toHaveLength(1);
  expect((await read(id)).status).toBe("succeeded");
});

it("T10: finds a refund that was made before a timeout, and makes no second one", async () => {
  const { id } = await sendWithoutAnswer("timeout_after");
  expect(await read(id)).toMatchObject({
    status: "processing",
    providerRefundId: null,
  });

  await letTimePass(id, "61 seconds");
  await executeRefund(test.core, id);
  expect(await read(id)).toMatchObject({
    status: "succeeded",
    providerRefundId: expect.stringMatching(/^re_/),
  });
  expect(test.fake.refundCalls).toHaveLength(1);
  expect(madeAtProvider(id)).toHaveLength(1);
});

it("waits a minute after a call before it looks or calls again", async () => {
  const { id } = await sendWithoutAnswer("timeout_before");
  await letTimePass(id, "50 seconds");
  const findRefund = vi.spyOn(test.core.providers.get("fake"), "findRefund");
  await expect(executeRefund(test.core, id)).rejects.toThrow();
  expect(findRefund).not.toHaveBeenCalled();
  expect(test.fake.refundCalls).toHaveLength(1);
});

it("calls again with the same key when the refund isn't there, and never moves the start time", async () => {
  const { id } = await sendWithoutAnswer("timeout_before");
  await letTimePass(id, "22 hours");
  const { callStartedAt } = await read(id);
  await sendWithoutAnswer("timeout_before", id);
  // Otherwise every new try would add 23 hours.
  expect((await read(id)).callStartedAt).toEqual(callStartedAt);

  await letTimePass(id, "2 minutes");
  await executeRefund(test.core, id);
  const [first, ...others] = test.fake.refundCalls;
  expect(first).toMatchObject({ refundId: id, attempt: 1 });
  expect(others).toEqual([first, first]);
  expect((await read(id)).status).toBe("succeeded");
  expect(madeAtProvider(id)).toHaveLength(1);
});

it("calls again once when many jobs saw at the same moment that the refund isn't there", async () => {
  const { db } = test.core;
  const { id } = await sendWithoutAnswer("timeout_before");
  await letTimePass(id, "2 minutes");
  let jobs: Promise<void>[] = [];
  await db.transaction(async (tx) => {
    // Holds the refund until every job has looked and wants to call again.
    await tx.select().from(refunds).where(eq(refunds.id, id)).for("update");
    jobs = Array.from({ length: 5 }, () => executeRefund(test.core, id));
    await expect
      .poll(async () => {
        const { rows } = await db.execute(
          sql`SELECT 1 FROM pg_locks WHERE NOT granted`,
        );
        return rows.length;
      })
      .toBe(5);
  });
  await Promise.all(jobs);
  expect(test.fake.refundCalls).toHaveLength(2);
  expect((await read(id)).status).toBe("succeeded");
});

it("doesn't call again when the 23 hours end while it looks", async () => {
  const { id } = await sendWithoutAnswer("timeout_before");
  await letTimePass(id, "22 hours 59 minutes");
  vi.spyOn(
    test.core.providers.get("fake"),
    "findRefund",
  ).mockImplementationOnce(async () => {
    await letTimePass(id, "2 minutes");
    return undefined;
  });
  await executeRefund(test.core, id);
  expect(test.fake.refundCalls).toHaveLength(1);
});

it("T11: without a clear answer after 23 hours, a person decides and nothing is sent", async () => {
  const { id, paymentId } = await sendWithoutAnswer("timeout_before");
  await letTimePass(id, "23 hours 1 minute");
  await executeRefund(test.core, id);
  expect(await read(id)).toMatchObject({ status: "needs_review", attempt: 1 });
  expect(test.fake.refundCalls).toHaveLength(1);
  expect(await reserved(paymentId)).toBe(1000);
  expect(loggedErrors()).toMatchObject([
    { refund_id: id, payment_id: paymentId },
  ]);

  await executeRefund(test.core, id);
  expect(test.fake.refundCalls).toHaveLength(1);
});

it("only looks on the last try, and then a person decides", async () => {
  const missing = await sendWithoutAnswer("timeout_before");
  const made = await sendWithoutAnswer("timeout_after");
  for (const { id } of [missing, made]) {
    await letTimePass(id, "2 minutes");
    await executeRefund(test.core, id, { isLastTry: true });
  }
  expect((await read(missing.id)).status).toBe("needs_review");
  expect((await read(made.id)).status).toBe("succeeded");
  expect(test.fake.refundCalls).toHaveLength(2);
});

it("doesn't call when it can't look first", async () => {
  const { id } = await sendWithoutAnswer("timeout_after");
  await letTimePass(id, "2 minutes");
  vi.spyOn(test.core.providers.get("fake"), "findRefund").mockRejectedValueOnce(
    new ProviderUnclearError("timeout"),
  );
  await expect(executeRefund(test.core, id)).rejects.toThrow("timeout");
  expect(test.fake.refundCalls).toHaveLength(1);
  expect((await read(id)).status).toBe("processing");
});

it("fails a refused refund and gives its amount back, once", async () => {
  const payment = await createPaidPayment(test);
  const kept = await createTestRefund(test, { paymentId: payment.id });
  const refused = await createTestRefund(test, {
    paymentId: payment.id,
    amount: 500,
  });
  expect(await reserved(payment.id)).toBe(1500);
  vi.spyOn(
    test.core.providers.get("fake"),
    "createRefund",
  ).mockRejectedValueOnce(new ProviderRejectedError("charge_disputed"));

  await executeRefund(test.core, refused.id);
  await executeRefund(test.core, refused.id);
  await giveUpRefund(test.core, refused.id);
  expect(await read(refused.id)).toMatchObject({
    status: "failed",
    failureCode: "charge_disputed",
  });
  expect(await reserved(payment.id)).toBe(1000);
  expect((await read(kept.id)).status).toBe("pending");
});

it("keeps the reserved amount when the refund can't be saved as failed", async () => {
  const { id, paymentId } = await createTestRefund(test);
  vi.spyOn(
    test.core.providers.get("fake"),
    "createRefund",
  ).mockRejectedValueOnce(new ProviderRejectedError("charge_disputed"));
  // The timeline event is the last write, so all others have to be undone.
  await test.core.db.execute(sql`
    ALTER TABLE timeline_events ADD CONSTRAINT stop CHECK (type <> 'refund.failed') NOT VALID`);
  try {
    await expect(executeRefund(test.core, id)).rejects.toThrow();
  } finally {
    await test.core.db.execute(
      sql`ALTER TABLE timeline_events DROP CONSTRAINT stop`,
    );
  }
  expect((await read(id)).status).toBe("processing");
  expect(await reserved(paymentId)).toBe(1000);
});

it("tries again later when our provider key is wrong, and logs an error", async () => {
  const { id } = await createTestRefund(test);
  vi.spyOn(
    test.core.providers.get("fake"),
    "createRefund",
  ).mockRejectedValueOnce(new ProviderSetupError("bad_key"));
  await expect(executeRefund(test.core, id)).rejects.toThrow("bad_key");
  expect((await read(id)).status).toBe("processing");
  expect(loggedErrors()).toMatchObject([{ refund_id: id }]);
});

it("waits for a refund that is still on its way at the provider, and never sends it again", async () => {
  const { id } = await createTestRefund(test);
  test.fake.startNextRefundAs("pending");
  await executeRefund(test.core, id);
  expect(await read(id)).toMatchObject({
    status: "processing",
    providerRefundId: expect.stringMatching(/^re_/),
  });

  await letTimePass(id, "3 days");
  await executeRefund(test.core, id);
  expect((await read(id)).status).toBe("processing");

  // Not even when the provider doesn't show it any more.
  vi.spyOn(test.core.providers.get("fake"), "findRefund").mockResolvedValueOnce(
    undefined,
  );
  await expect(executeRefund(test.core, id)).rejects.toThrow();
  expect((await read(id)).status).toBe("processing");

  test.fake.settleRefund(id, "succeeded");
  await executeRefund(test.core, id);
  expect((await read(id)).status).toBe("succeeded");
  expect(test.fake.refundCalls).toHaveLength(1);
});

it("gives up only on a refund without an answer", async () => {
  const pending = await createTestRefund(test);
  const onItsWay = await createTestRefund(test);
  test.fake.startNextRefundAs("pending");
  await executeRefund(test.core, onItsWay.id);
  const done = await createTestRefund(test);
  await executeRefund(test.core, done.id);
  for (const { id } of [pending, onItsWay, done]) {
    await giveUpRefund(test.core, id);
  }
  expect((await read(pending.id)).status).toBe("pending");
  expect((await read(onItsWay.id)).status).toBe("processing");
  expect((await read(done.id)).status).toBe("succeeded");
  expect(loggedErrors()).toEqual([]);
});

const personalChoices = [
  ["Check Stripe again", checkRefund],
  ["Retry", retryRefund],
  ["Mark as failed", markRefundFailed],
] as const;

it.each(
  personalChoices,
)("%s saves a refund that is there after all, and does nothing else", async (_, choose) => {
  const { id, paymentId } = await refundInReview("timeout_after");
  expect(await choose(test.core, id, "user_1")).toMatchObject({
    status: "succeeded",
    attempt: 1,
    providerRefundId: expect.stringMatching(/^re_/),
  });
  expect((await timeline(id)).at(-1)).toBe("refund.succeeded by user_1");
  expect(await reserved(paymentId)).toBe(1000);
  expect(test.fake.refundCalls).toHaveLength(1);
});

it.each(
  personalChoices,
)("%s changes nothing when the provider can't be asked", async (_, choose) => {
  const before = await refundInReview("timeout_before");
  vi.spyOn(test.core.providers.get("fake"), "findRefund").mockRejectedValueOnce(
    new ProviderUnclearError("timeout"),
  );
  await expect(choose(test.core, before.id, "user_1")).rejects.toThrow();
  expect(await read(before.id)).toEqual(before);
});

it.each(
  personalChoices,
)("%s does nothing for a refund that isn't in review", async (_, choose) => {
  const { id } = await createTestRefund(test);
  const before = await read(id);
  expect(await choose(test.core, id, "user_1")).toEqual(before);
  await expect(choose(test.core, "ref_unknown", "user_1")).rejects.toThrow(
    "No such refund",
  );
});

it("Check Stripe again changes nothing when the refund isn't there", async () => {
  const before = await refundInReview("timeout_before");
  const queuedBefore = await queued(before.id);
  expect(await checkRefund(test.core, before.id, "user_1")).toEqual(before);
  expect(await queued(before.id)).toBe(queuedBefore);
});

it("keeps a refund that Stripe is still working on out of review, and never sends it again", async () => {
  const { id } = await refundInReview("timeout_after");
  test.fake.settleRefund(id, "pending");
  expect(await retryRefund(test.core, id, "user_1")).toMatchObject({
    status: "processing",
    attempt: 1,
    providerRefundId: expect.stringMatching(/^re_/),
  });
  await letTimePass(id, "2 minutes");
  await executeRefund(test.core, id);
  expect(test.fake.refundCalls).toHaveLength(1);
});

it("Retry sends it again with a new key, once, also after two clicks at once", async () => {
  const { id } = await refundInReview("timeout_before");
  const queuedBefore = await queued(id);
  await Promise.all([
    retryRefund(test.core, id, "user_1"),
    retryRefund(test.core, id, "user_2"),
  ]);
  expect(await read(id)).toMatchObject({
    status: "processing",
    attempt: 2,
    callStartedAt: null,
  });
  expect(await queued(id)).toBe(queuedBefore + 1);

  await executeRefund(test.core, id);
  expect(test.fake.refundCalls.map((call) => call.attempt)).toEqual([1, 2]);
  expect((await read(id)).status).toBe("succeeded");
  expect(madeAtProvider(id)).toHaveLength(1);
});

it("doesn't send a retried refund when the first one turns up before the job runs", async () => {
  const { id } = await refundInReview("timeout_after");
  // The provider doesn't show it yet when the person presses Retry.
  vi.spyOn(test.core.providers.get("fake"), "findRefund").mockResolvedValueOnce(
    undefined,
  );
  await retryRefund(test.core, id, "user_1");
  expect((await read(id)).attempt).toBe(2);

  await executeRefund(test.core, id);
  expect((await read(id)).status).toBe("succeeded");
  expect(test.fake.refundCalls).toHaveLength(1);
});

it("Mark as failed gives the amount back, once, also after two clicks at once", async () => {
  const { id, paymentId } = await refundInReview("timeout_before");
  await Promise.all([
    markRefundFailed(test.core, id, "user_1"),
    markRefundFailed(test.core, id, "user_2"),
  ]);
  expect(await read(id)).toMatchObject({
    status: "failed",
    failureCode: "marked_as_failed",
  });
  expect(await reserved(paymentId)).toBe(0);
});

it("lets only one of Retry and Mark as failed through", async () => {
  const { id, paymentId } = await refundInReview("timeout_before");
  await Promise.all([
    retryRefund(test.core, id, "user_1"),
    markRefundFailed(test.core, id, "user_2"),
  ]);
  const { status } = await read(id);
  expect(["processing", "failed"]).toContain(status);
  expect(await reserved(paymentId)).toBe(status === "failed" ? 0 : 1000);
});

it("refuses Retry and Mark as failed in the first minute, because a call may still be running", async () => {
  const { id } = await sendWithoutAnswer("timeout_before");
  await giveUpRefund(test.core, id);
  for (const choose of [retryRefund, markRefundFailed]) {
    await expect(choose(test.core, id, "user_1")).rejects.toMatchObject({
      code: "refund_in_progress",
    });
  }
  expect((await read(id)).status).toBe("needs_review");
  expect((await checkRefund(test.core, id, "user_1")).status).toBe(
    "needs_review",
  );
});

it("ignores a late refusal of the first call after a person pressed Retry", async () => {
  const { id, paymentId } = await createTestRefund(test);
  vi.spyOn(
    test.core.providers.get("fake"),
    "createRefund",
  ).mockImplementationOnce(async () => {
    await giveUpRefund(test.core, id);
    await letTimePass(id, "1 hour");
    await retryRefund(test.core, id, "user_1");
    throw new ProviderRejectedError("too_late");
  });
  await executeRefund(test.core, id);
  expect(await read(id)).toMatchObject({ status: "processing", attempt: 2 });
  expect(await reserved(paymentId)).toBe(1000);
});

/** Attempt 1 exists at the provider, but nobody could see it when a person pressed Retry. */
async function retriedTooEarly() {
  const refund = await refundInReview("timeout_after");
  vi.spyOn(test.core.providers.get("fake"), "findRefund").mockResolvedValueOnce(
    undefined,
  );
  await retryRefund(test.core, refund.id, "user_1");
  return refund;
}
/** Runs the job for attempt 2. `during` happens while the provider works on the call. */
async function sendSecondAttempt(id: string, during: () => Promise<unknown>) {
  const provider = test.core.providers.get("fake");
  const { createRefund } = test.fake;
  vi.spyOn(provider, "findRefund").mockResolvedValueOnce(undefined);
  vi.spyOn(provider, "createRefund").mockImplementationOnce(async (input) => {
    await during();
    return createRefund(input);
  });
  await executeRefund(test.core, id);
}
const webhookFor = (id: string) => syncRefundById(test.core, id, "webhook");

it("the failure of an old attempt never ends a newer one that is being sent", async () => {
  const { id, paymentId } = await retriedTooEarly();
  test.fake.settleRefund(id, "failed");
  await sendSecondAttempt(id, async () => {
    expect(await webhookFor(id)).toBe(true);
    expect((await read(id)).status).toBe("processing");
    // Otherwise the same money could be refunded again.
    expect(await reserved(paymentId)).toBe(1000);
  });
  expect(await read(id)).toMatchObject({ status: "succeeded", attempt: 2 });
  expect(await reserved(paymentId)).toBe(1000);
});

it("an old attempt that is still on its way says nothing about a newer one", async () => {
  const { id } = await retriedTooEarly();
  test.fake.settleRefund(id, "pending");
  await sendSecondAttempt(id, async () => {
    await webhookFor(id);
    expect(await read(id)).toMatchObject({
      status: "processing",
      providerRefundId: null,
    });
    await giveUpRefund(test.core, id);
    await webhookFor(id);
    expect(await read(id)).toMatchObject({
      status: "needs_review",
      providerRefundId: null,
    });
  });
  expect(await read(id)).toMatchObject({
    status: "succeeded",
    providerRefundId: expect.stringMatching(/:2$/),
  });
});

it("goes on with a newer attempt when only the old one is there, as failed", async () => {
  const { id } = await retriedTooEarly();
  test.fake.settleRefund(id, "failed");
  test.fake.failNextRefund("timeout_before");
  await expect(sendSecondAttempt(id, async () => {})).rejects.toThrow(
    "timeout",
  );
  await letTimePass(id, "2 minutes");
  await executeRefund(test.core, id);
  expect(test.fake.refundCalls.map((call) => call.attempt)).toEqual([1, 2, 2]);
  expect(await read(id)).toMatchObject({ status: "succeeded", attempt: 2 });
});

it("follows the old attempt when it turns up before the newer one was sent", async () => {
  const { id, paymentId } = await retriedTooEarly();
  test.fake.settleRefund(id, "pending");
  await executeRefund(test.core, id);
  expect(await read(id)).toMatchObject({
    status: "processing",
    providerRefundId: expect.stringMatching(/:1$/),
  });

  test.fake.settleRefund(id, "failed");
  await webhookFor(id);
  expect((await read(id)).status).toBe("failed");
  expect(await reserved(paymentId)).toBe(0);
  expect(test.fake.refundCalls).toHaveLength(1);
});

it("never sends a newer attempt once the old one was seen at the provider", async () => {
  const { id } = await retriedTooEarly();
  test.fake.settleRefund(id, "pending");
  await executeRefund(test.core, id);
  vi.spyOn(test.core.providers.get("fake"), "findRefund").mockResolvedValueOnce(
    undefined,
  );
  await executeRefund(test.core, id);
  expect(test.fake.refundCalls).toHaveLength(1);
  expect((await read(id)).status).toBe("processing");
});

it("logs a warning, once, when a finished refund fails at the provider", async () => {
  const { id, paymentId } = await createTestRefund(test);
  await executeRefund(test.core, id);
  test.fake.settleRefund(id, "failed");
  await webhookFor(id);
  await webhookFor(id);
  expect(test.logs.map((line) => JSON.parse(line))).toMatchObject([
    {
      level: 40,
      refund_id: id,
      payment_id: paymentId,
      status_before: "succeeded",
      failure_code: "declined",
    },
  ]);
});

it("a refund that was marked as failed succeeds when the provider paid it after all, once", async () => {
  const { id, paymentId } = await refundInReview("timeout_after");
  vi.spyOn(test.core.providers.get("fake"), "findRefund").mockResolvedValueOnce(
    undefined,
  );
  await markRefundFailed(test.core, id, "user_1");
  expect(await reserved(paymentId)).toBe(0);

  await Promise.all([webhookFor(id), webhookFor(id), webhookFor(id)]);
  expect(await read(id)).toMatchObject({
    status: "succeeded",
    failureCode: null,
    providerRefundId: expect.stringMatching(/^re_/),
  });
  expect(await reserved(paymentId)).toBe(1000);
  expect((await timeline(id)).slice(-2)).toEqual([
    "refund.failed by user_1",
    "refund.succeeded by webhook",
  ]);
  expect(loggedErrors()).toMatchObject([
    { refund_id: id, payment_id: paymentId },
  ]);
});

it("saves and logs a paid refund that a person marks as failed at the same moment", async () => {
  const { id, paymentId } = await refundInReview("timeout_after");
  const { findRefund } = test.fake;
  const look = vi.spyOn(test.core.providers.get("fake"), "findRefund");
  look.mockImplementationOnce(async (input) => {
    look.mockResolvedValueOnce(undefined);
    await markRefundFailed(test.core, id, "user_1");
    return findRefund(input);
  });
  await webhookFor(id);
  expect((await read(id)).status).toBe("succeeded");
  expect(await reserved(paymentId)).toBe(1000);
  expect(loggedErrors()).toMatchObject([{ refund_id: id }]);
});

it.each([
  ["succeeded", "succeeded"],
  ["pending", "processing"],
] as const)("Mark as failed changes nothing when a webhook saves a %s refund first", async (atProvider, status) => {
  const { id, paymentId } = await refundInReview("timeout_after");
  test.fake.settleRefund(id, atProvider);
  vi.spyOn(
    test.core.providers.get("fake"),
    "findRefund",
  ).mockImplementationOnce(async () => {
    // The provider doesn't show it to us yet, but does to the webhook a moment later.
    await webhookFor(id);
    return undefined;
  });
  expect(await markRefundFailed(test.core, id, "user_1")).toMatchObject({
    status,
    failureCode: null,
    providerRefundId: expect.stringMatching(/^re_/),
  });
  // Otherwise the same money could be refunded again.
  expect(await reserved(paymentId)).toBe(1000);
  expect((await timeline(id)).at(-1)).toBe(`refund.${status} by webhook`);
});

it("a refusal changes nothing when a webhook already saved the refund as paid", async () => {
  const { id, paymentId } = await createTestRefund(test);
  const { createRefund } = test.fake;
  vi.spyOn(
    test.core.providers.get("fake"),
    "createRefund",
  ).mockImplementationOnce(async (input) => {
    await createRefund(input);
    await webhookFor(id);
    throw new ProviderRejectedError("charge_already_refunded");
  });
  await executeRefund(test.core, id);
  expect(await read(id)).toMatchObject({
    status: "succeeded",
    failureCode: null,
  });
  expect(await reserved(paymentId)).toBe(1000);
});

it("takes a refund out of review when the running call says that it is on its way", async () => {
  const { id } = await createTestRefund(test);
  const { createRefund } = test.fake;
  test.fake.startNextRefundAs("pending");
  vi.spyOn(
    test.core.providers.get("fake"),
    "createRefund",
  ).mockImplementationOnce(async (input) => {
    await giveUpRefund(test.core, id);
    expect((await read(id)).status).toBe("needs_review");
    return createRefund(input);
  });
  await executeRefund(test.core, id);
  expect(await read(id)).toMatchObject({
    status: "processing",
    providerRefundId: expect.stringMatching(/^re_/),
  });
  expect(await timeline(id)).toEqual([
    "refund.created by api",
    "refund.processing by api",
    "refund.needs_review by api",
    "refund.processing by api",
  ]);
});

it("doesn't give up on a refund when its answer is saved at the same moment", async () => {
  const { id } = await sendWithoutAnswer("timeout_after");
  test.fake.settleRefund(id, "pending");
  const { db } = test.core;
  const transaction = db.transaction.bind(db);
  vi.spyOn(db, "transaction").mockImplementationOnce(async (work, config) => {
    // It has read the refund without an answer, and is about to save its decision.
    await webhookFor(id);
    return transaction(work, config);
  });
  await giveUpRefund(test.core, id);
  expect(await read(id)).toMatchObject({
    status: "processing",
    providerRefundId: expect.stringMatching(/^re_/),
  });
  expect(loggedErrors()).toEqual([]);
});

it("never reserves more than the payment when the freed amount was used for another refund", async () => {
  const payment = await createPaidPayment(test);
  const { id } = await createTestRefund(test, {
    paymentId: payment.id,
    amount: 4500,
  });
  test.fake.failNextRefund("timeout_after");
  await expect(executeRefund(test.core, id)).rejects.toThrow("timeout");
  await giveUpRefund(test.core, id);
  await letTimePass(id, "1 hour");
  vi.spyOn(test.core.providers.get("fake"), "findRefund").mockResolvedValueOnce(
    undefined,
  );
  await markRefundFailed(test.core, id, "user_1");
  const other = await createTestRefund(test, { paymentId: payment.id });
  test.logs.length = 0;

  await expect(webhookFor(id)).rejects.toThrow("another refund");
  expect((await read(id)).status).toBe("failed");
  expect(await reserved(payment.id)).toBe(1000);
  expect(loggedErrors()).toMatchObject([{ refund_id: id }]);

  // The provider refuses the other one, because all the money is gone. Then there is room again.
  await executeRefund(test.core, other.id);
  expect((await read(other.id)).status).toBe("failed");
  await webhookFor(id);
  expect((await read(id)).status).toBe("succeeded");
  expect(await reserved(payment.id)).toBe(4500);
});

it("an old answer never brings back a refund that the bank returned", async () => {
  const { id, paymentId } = await createTestRefund(test);
  await executeRefund(test.core, id);
  const { findRefund } = test.fake;
  vi.spyOn(
    test.core.providers.get("fake"),
    "findRefund",
  ).mockImplementationOnce(async (input) => {
    const paid = await findRefund(input);
    test.fake.settleRefund(id, "failed");
    await webhookFor(id);
    return paid;
  });
  await webhookFor(id);
  expect((await read(id)).status).toBe("failed");
  expect(await reserved(paymentId)).toBe(0);
});

it("logs an error while the provider still works on a refund that is marked as failed", async () => {
  const { id, paymentId } = await refundInReview("timeout_after");
  vi.spyOn(test.core.providers.get("fake"), "findRefund").mockResolvedValueOnce(
    undefined,
  );
  await markRefundFailed(test.core, id, "user_1");
  test.fake.settleRefund(id, "pending");
  await webhookFor(id);
  expect((await read(id)).status).toBe("failed");
  expect(loggedErrors()).toMatchObject([{ refund_id: id }]);

  test.fake.settleRefund(id, "succeeded");
  await webhookFor(id);
  expect((await read(id)).status).toBe("succeeded");
  expect(await reserved(paymentId)).toBe(1000);
});
