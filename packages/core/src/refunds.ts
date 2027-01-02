import { payments, refunds, type Tx, timelineEvents } from "@workspace/db";
import { and, eq, inArray, isNull, lte, or, type SQL, sql } from "drizzle-orm";
import { type Core, reportBadKey } from "./context";
import { FairbackError } from "./errors";
import { createOnce, type Idempotency } from "./idempotency";
import { newId } from "./ids";
import { formatDollars } from "./money";
import {
  type ProviderRefund,
  ProviderRejectedError,
  ProviderUnclearError,
} from "./providers";
import { type RefundStatus, refundStatusesBefore } from "./status";

export type Refund = typeof refunds.$inferSelect;
export type NewRefund = {
  paymentId: string;
  /** Leave it out to refund everything that is left. */
  amount?: number;
  reason: string;
};
/** api, webhook, reconcile, agent or a user ID. */
type Actor = string;

/**
 * Stripe forgets an idempotency key after 24 hours or more. From then on, the same call makes a
 * second refund, so we stop an hour before that.
 */
const keyStillWorks = sql<boolean>`${refunds.callStartedAt} > now() - interval '23 hours'`;
/**
 * Every call sets `updated_at` just before it starts. A minute later it has ended, and the provider
 * shows its refund if there is one.
 */
const lastCallIsOver = sql<boolean>`${refunds.updatedAt} < now() - interval '60 seconds'`;

const isSameAttempt = ({ attempt }: { attempt: number }) =>
  eq(refunds.attempt, attempt);

/**
 * For a decision made without the provider's refund. It can't change a newer attempt, or a refund
 * whose answer was saved since we read it.
 */
const isUnanswered = (refund: Refund) =>
  and(isSameAttempt(refund), isNull(refunds.providerRefundId));

/**
 * The only way to change a status. Returns nothing if someone else got there first. A failed refund
 * gives its amount back in the same transaction, and one that was paid after all takes it again.
 */
async function changeStatus(
  tx: Tx,
  refund: Refund,
  to: RefundStatus,
  actor: Actor,
  values: Partial<Refund> = {},
  onlyIf: SQL | undefined = isUnanswered(refund),
): Promise<{ before: RefundStatus } | undefined> {
  const { id, paymentId, amount } = refund;
  // The lock keeps this status true until the end, so the amount is counted exactly once.
  const [locked] = await tx
    .select({ before: refunds.status })
    .from(refunds)
    .where(eq(refunds.id, id))
    .for("update");
  const [changed] = await tx
    .update(refunds)
    .set({ ...values, status: to })
    .where(
      and(
        eq(refunds.id, id),
        inArray(refunds.status, refundStatusesBefore(to)),
        onlyIf,
      ),
    )
    .returning({ id: refunds.id });
  if (!locked || !changed) return undefined;
  if (to === "failed") {
    await tx
      .update(payments)
      .set({
        amountRefundReserved: sql`${payments.amountRefundReserved} - ${amount}`,
      })
      .where(eq(payments.id, paymentId));
  } else if (locked.before === "failed") {
    await reserveAgain(tx, refund);
  }
  await tx.insert(timelineEvents).values({
    paymentId,
    refundId: id,
    type: `refund.${to}`,
    actor,
    data: {
      ...(values.failureCode ? { failure_code: values.failureCode } : {}),
      ...(values.attempt ? { attempt: values.attempt } : {}),
    },
  });
  return locked;
}

/**
 * Throws if another refund has reserved the amount since then. The provider never pays more than
 * the payment, so it refuses that other refund, and a later try finds room.
 */
async function reserveAgain(tx: Tx, { paymentId, amount }: Refund) {
  const reserved = sql`${payments.amountRefundReserved} + ${amount}`;
  const [payment] = await tx
    .update(payments)
    .set({ amountRefundReserved: reserved })
    .where(and(eq(payments.id, paymentId), lte(reserved, payments.amount)))
    .returning({ id: payments.id });
  if (!payment) {
    throw new FairbackError(
      "refund_exceeds_payment",
      "Stripe paid this refund after all, but its amount is now reserved for another refund.",
    );
  }
}

/** An API key, or a person in the dashboard. */
export type RefundCreator = { apiKeyId: string } | { userId: string };

/** Reserves the amount and saves the refund with its job. The job sends it to the provider. */
export async function createRefund(
  core: Core,
  input: RefundCreator & { idempotency: Idempotency; refund: NewRefund },
): Promise<{ refund: Refund; replayed: boolean }> {
  const { paymentId, reason } = input.refund;
  const newRefundId = newId("ref");
  const { id, replayed } = await createOnce(
    core.db,
    input.idempotency,
    newRefundId,
    async (tx) => {
      const amount =
        input.refund.amount ?? (await lockAmountLeft(tx, paymentId));
      await addRefund(core, tx, {
        id: newRefundId,
        paymentId,
        amount,
        reason,
        ...("userId" in input
          ? { createdBy: input.userId, actor: input.userId }
          : {
              createdBy: input.apiKeyId,
              actor: "api",
              data: { api_key_id: input.apiKeyId },
            }),
      });
    },
  );
  return { refund: await getRefund(core, id), replayed };
}

/**
 * Reserves the amount and saves a new refund with its event and its job. It is part of the caller's
 * transaction. Every refund starts here, whoever asked for it.
 */
export async function addRefund(
  { jobs }: Pick<Core, "jobs">,
  tx: Tx,
  {
    actor,
    data,
    ...refund
  }: Pick<Refund, "id" | "paymentId" | "amount" | "reason" | "createdBy"> & {
    refundRequestId?: string;
    /** For the timeline. */
    actor: Actor;
    data?: Record<string, unknown>;
  },
): Promise<void> {
  const { id, paymentId, amount } = refund;
  const { currency } = await reserve(tx, paymentId, amount);
  await tx.insert(refunds).values({ ...refund, currency });
  await tx.insert(timelineEvents).values({
    paymentId,
    refundId: id,
    type: "refund.created",
    actor,
    data,
  });
  await jobs.send(tx, "refund.execute", { refund_id: id });
}

/** Other refunds of this payment wait until the transaction ends, so the answer stays right. */
async function lockAmountLeft(tx: Tx, paymentId: string): Promise<number> {
  const [payment] = await tx
    .select()
    .from(payments)
    .where(eq(payments.id, paymentId))
    .for("update");
  const left = payment ? payment.amount - payment.amountRefundReserved : 0;
  if (left === 0) throw await whyNotRefundable(tx, paymentId);
  return left;
}

/** One statement, so two refunds at the same moment can't both take the last cents. */
async function reserve(tx: Tx, paymentId: string, amount: number) {
  const reserved = sql`${payments.amountRefundReserved} + ${amount}`;
  const [payment] = await tx
    .update(payments)
    .set({ amountRefundReserved: reserved })
    .where(
      and(
        eq(payments.id, paymentId),
        eq(payments.status, "succeeded"),
        lte(reserved, payments.amount),
      ),
    )
    .returning({ currency: payments.currency });
  if (!payment) throw await whyNotRefundable(tx, paymentId);
  return payment;
}

async function whyNotRefundable(
  tx: Tx,
  paymentId: string,
): Promise<FairbackError> {
  const [payment] = await tx
    .select()
    .from(payments)
    .where(eq(payments.id, paymentId));
  if (!payment) return new FairbackError("not_found", "No such payment.");
  if (payment.status !== "succeeded") {
    return new FairbackError(
      "payment_not_refundable",
      `Only a succeeded payment can be refunded. This one is ${payment.status}.`,
    );
  }
  const left = payment.amount - payment.amountRefundReserved;
  return new FairbackError(
    "refund_exceeds_payment",
    left === 0
      ? "Nothing is left to refund on this payment."
      : `Only ${formatDollars(left)} can still be refunded.`,
  );
}

export async function getRefund(
  { db }: Pick<Core, "db">,
  id: string,
): Promise<Refund> {
  const [refund] = await db.select().from(refunds).where(eq(refunds.id, id));
  if (!refund) throw new FairbackError("not_found", "No such refund.");
  return refund;
}

/** A refund with what is needed to ask the provider about it. Postgres keeps the time. */
async function readRefund({ db }: Pick<Core, "db">, id: string) {
  const [found] = await db
    .select({
      refund: refunds,
      provider: payments.provider,
      providerPaymentId: payments.providerPaymentId,
      keyStillWorks,
      lastCallIsOver,
    })
    .from(refunds)
    .innerJoin(payments, eq(payments.id, refunds.paymentId))
    .where(eq(refunds.id, id));
  if (!found) throw new FairbackError("not_found", "No such refund.");
  const { providerPaymentId } = found;
  if (!providerPaymentId) throw new Error("The payment has no provider ID");
  return { ...found, providerPaymentId };
}
type FoundRefund = Awaited<ReturnType<typeof readRefund>>;

/**
 * Sends a refund to the provider, and finishes one that has no clear answer yet. This is the rule
 * that prevents a double refund, from SPEC.md section 8:
 *
 * 1. Save that we are going to call, then call.
 * 2. After a clear answer, save it.
 * 3. Without one, wait a minute and look for the refund at the provider. Only if it isn't there,
 *    call again with the same key, for up to 23 hours. After that, a person decides.
 *
 * Throws when it should be tried again later. Safe to run twice at once.
 */
export async function executeRefund(
  core: Core,
  id: string,
  {
    isLastTry = false,
    actor = "api",
  }: { isLastTry?: boolean; actor?: "api" | "reconcile" } = {},
): Promise<void> {
  const found = await readRefund(core, id);
  const { refund } = found;
  if (refund.status !== "pending" && refund.status !== "processing") return;

  if (refund.callStartedAt === null) {
    // A person pressed Retry. The refund of an earlier attempt may have turned up since then.
    if (refund.attempt > 1 && (await syncRefund(core, found, actor))) return;
    if (await startFirstCall(core, refund, actor)) {
      await callProvider(core, found, actor);
    }
    return;
  }

  if (!found.lastCallIsOver) throw new ProviderUnclearError("called_just_now");
  if (await syncRefund(core, found, actor)) return;
  if (refund.providerRefundId !== null) {
    throw new Error("The provider doesn't show a refund that it made before");
  }
  if (isLastTry || !found.keyStillWorks) {
    await askPerson(core, refund, actor);
  } else if (await startRepeatedCall(core, refund)) {
    await callProvider(core, found, actor);
  }
}

/** Commits `call_started_at` before the call. Only one caller gets `true` for each attempt. */
const startFirstCall = (core: Core, refund: Refund, actor: Actor) =>
  core.db.transaction(async (tx) => {
    const [started] = await tx
      .update(refunds)
      .set({ status: "processing", callStartedAt: sql`now()` })
      .where(
        and(
          eq(refunds.id, refund.id),
          eq(refunds.attempt, refund.attempt),
          inArray(refunds.status, ["pending", "processing"]),
          isNull(refunds.callStartedAt),
          isNull(refunds.providerRefundId),
        ),
      )
      .returning({ id: refunds.id });
    if (!started) return false;
    if (refund.status === "pending") {
      await tx.insert(timelineEvents).values({
        paymentId: refund.paymentId,
        refundId: refund.id,
        type: "refund.processing",
        actor,
      });
    }
    return true;
  });

/** Checks everything again just before the call. `call_started_at` stays, because the key does. */
async function startRepeatedCall({ db }: Core, refund: Refund) {
  const started = await db
    .update(refunds)
    .set({ updatedAt: sql`now()` })
    .where(
      and(
        eq(refunds.id, refund.id),
        eq(refunds.attempt, refund.attempt),
        eq(refunds.status, "processing"),
        isNull(refunds.providerRefundId),
        keyStillWorks,
        lastCallIsOver,
      ),
    )
    .returning({ id: refunds.id });
  return started.length > 0;
}

async function callProvider(core: Core, found: FoundRefund, actor: Actor) {
  const { refund, provider, providerPaymentId } = found;
  const about = { refund_id: refund.id, payment_id: refund.paymentId };
  try {
    const answer = await core.providers.get(provider).createRefund({
      refundId: refund.id,
      attempt: refund.attempt,
      paymentId: providerPaymentId,
      amount: refund.amount,
    });
    await saveAnswer(core, refund, answer, actor);
  } catch (err) {
    reportBadKey(core, about, err);
    if (!(err instanceof ProviderRejectedError)) throw err;
    core.logger.warn({ ...about, err }, "The provider refused a refund");
    await core.db.transaction((tx) =>
      changeStatus(tx, refund, "failed", actor, { failureCode: err.code }),
    );
  }
}

/** Saves what the provider says about a refund. It may tell us the same thing many times. */
async function saveAnswer(
  core: Core,
  refund: Refund,
  answer: ProviderRefund,
  actor: Actor,
) {
  const about = { refund_id: refund.id, payment_id: refund.paymentId };
  if (answer.status === "pending") {
    await savePending(core, refund, answer, actor);
  } else if (answer.status === "failed") {
    const changed = await core.db.transaction((tx) =>
      changeStatus(
        tx,
        refund,
        "failed",
        actor,
        valuesOf(answer),
        isLatest(answer),
      ),
    );
    if (changed) {
      core.logger.warn(
        {
          ...about,
          status_before: changed.before,
          failure_code: answer.failureCode,
        },
        "A refund failed at the provider. The customer didn't get the money.",
      );
    }
  } else {
    await savePaid(core, refund, answer, actor);
  }
}

const valuesOf = ({ id, failureCode }: ProviderRefund) => ({
  providerRefundId: id,
  failureCode,
});

/**
 * An older attempt only counts while the newer one was never sent. After that it says nothing about
 * the newer one, which may be on its way.
 */
const isLatest = (answer: ProviderRefund) =>
  or(isSameAttempt(answer), isNull(refunds.callStartedAt));

/** The provider itself told us that this one failed, which is final. So this answer is older. */
const isNotOutdated = ({ id }: ProviderRefund) =>
  sql`(${refunds.status} <> 'failed' OR ${refunds.providerRefundId} IS DISTINCT FROM ${id})`;

/** Money that was sent always counts, whatever the attempt, and also after we gave up on it. */
async function savePaid(
  core: Core,
  refund: Refund,
  answer: ProviderRefund,
  actor: Actor,
) {
  const about = { refund_id: refund.id, payment_id: refund.paymentId };
  try {
    const changed = await core.db.transaction((tx) =>
      changeStatus(
        tx,
        refund,
        "succeeded",
        actor,
        valuesOf(answer),
        isNotOutdated(answer),
      ),
    );
    if (changed?.before !== "failed") return;
    core.logger.error(
      about,
      "The provider paid a refund that was marked as failed here. It is now succeeded.",
    );
  } catch (err) {
    if (err instanceof FairbackError) {
      core.logger.error(
        { ...about, err },
        "The provider paid a refund that is marked as failed here, and it can't be saved yet.",
      );
    }
    throw err;
  }
}

/** Still on its way. It stays or becomes `processing`, and its ID stops any further call. */
async function savePending(
  core: Core,
  refund: Refund,
  answer: ProviderRefund,
  actor: Actor,
) {
  await core.db.transaction(async (tx) => {
    // It may have gone into review while the provider was working on our call.
    const leftReview = await changeStatus(
      tx,
      refund,
      "processing",
      actor,
      valuesOf(answer),
      isLatest(answer),
    );
    if (leftReview) return;
    await tx
      .update(refunds)
      .set({ providerRefundId: answer.id })
      .where(
        and(
          eq(refunds.id, refund.id),
          eq(refunds.status, "processing"),
          isNull(refunds.providerRefundId),
          isLatest(answer),
        ),
      );
  });
  const [failed] = await core.db
    .select({ id: refunds.id })
    .from(refunds)
    .where(
      and(
        eq(refunds.id, refund.id),
        eq(refunds.status, "failed"),
        isNotOutdated(answer),
      ),
    );
  if (failed) {
    core.logger.error(
      { refund_id: refund.id, payment_id: refund.paymentId },
      "The provider is still working on a refund that is marked as failed here.",
    );
  }
}

const findAtProvider = (
  core: Core,
  { refund, provider, providerPaymentId }: FoundRefund,
) =>
  core.providers
    .get(provider)
    .findRefund({ refundId: refund.id, paymentId: providerPaymentId });

/**
 * Looks for the refund at the provider and saves what it finds. Never sends anything. Returns false
 * if the provider has nothing that answers the current attempt.
 */
async function syncRefund(
  core: Core,
  found: FoundRefund,
  actor: Actor,
): Promise<boolean> {
  const { refund } = found;
  const answer = await findAtProvider(core, found);
  if (!answer) return false;
  await saveAnswer(core, refund, answer, actor);
  return (
    answer.status !== "failed" ||
    answer.attempt === refund.attempt ||
    refund.callStartedAt === null
  );
}

/** For webhooks. Returns false if the provider doesn't show the refund at all. */
export async function syncRefundById(core: Core, id: string, actor: Actor) {
  const found = await readRefund(core, id);
  const answer = await findAtProvider(core, found);
  if (answer) await saveAnswer(core, found.refund, answer, actor);
  return answer !== undefined;
}

async function askPerson(core: Core, refund: Refund, actor: Actor) {
  const changed = await core.db.transaction((tx) =>
    changeStatus(tx, refund, "needs_review", actor),
  );
  if (!changed) return;
  core.logger.error(
    { refund_id: refund.id, payment_id: refund.paymentId },
    "A refund has no clear answer. Someone has to check Stripe and decide.",
  );
}

/** For a refund whose job has used all its tries. Does nothing if the provider has the refund. */
export async function giveUpRefund(core: Core, id: string): Promise<void> {
  const refund = await getRefund(core, id);
  if (refund.providerRefundId !== null) return;
  await askPerson(core, refund, "api");
}

/** "Check Stripe again" for a refund in `needs_review`. It never sends a refund. */
export async function checkRefund(
  core: Core,
  id: string,
  userId: string,
): Promise<Refund> {
  await findInReview(core, id, userId);
  return getRefund(core, id);
}

/** "Retry" for a refund in `needs_review`. Sends it with a new key, if Stripe doesn't have it. */
export async function retryRefund(
  core: Core,
  id: string,
  userId: string,
): Promise<Refund> {
  const refund = await findInReview(core, id, userId, { mustWait: true });
  if (refund) {
    await core.db.transaction(async (tx) => {
      const changed = await changeStatus(tx, refund, "processing", userId, {
        attempt: refund.attempt + 1,
        callStartedAt: null,
      });
      if (changed) {
        await core.jobs.send(tx, "refund.execute", { refund_id: id });
      }
    });
  }
  return getRefund(core, id);
}

/** "Mark as failed" for a refund in `needs_review`. Gives the amount back, if Stripe has no refund. */
export async function markRefundFailed(
  core: Core,
  id: string,
  userId: string,
): Promise<Refund> {
  const refund = await findInReview(core, id, userId, { mustWait: true });
  if (refund) {
    await core.db.transaction((tx) =>
      changeStatus(tx, refund, "failed", userId, {
        failureCode: "marked_as_failed",
      }),
    );
  }
  return getRefund(core, id);
}

/** Returns the refund only if it is in review and the provider has just said that it isn't there. */
async function findInReview(
  core: Core,
  id: string,
  userId: string,
  { mustWait = false } = {},
): Promise<Refund | undefined> {
  const found = await readRefund(core, id);
  if (found.refund.status !== "needs_review") return undefined;
  if (mustWait && !found.lastCallIsOver) {
    throw new FairbackError(
      "refund_in_progress",
      "Stripe may still be working on the last try. Wait a minute and try again.",
    );
  }
  try {
    return (await syncRefund(core, found, userId)) ? undefined : found.refund;
  } catch (err) {
    reportBadKey(core, { refund_id: id }, err);
    throw err;
  }
}
