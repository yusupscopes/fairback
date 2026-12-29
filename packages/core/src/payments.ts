import {
  orders,
  payments,
  refunds,
  type Tx,
  timelineEvents,
} from "@workspace/db";
import { and, desc, eq, inArray, type SQL, sql } from "drizzle-orm";
import type { Core } from "./context";
import { FairbackError } from "./errors";
import { createOnce, type Idempotency } from "./idempotency";
import { newId } from "./ids";
import {
  ProviderRejectedError,
  ProviderSetupError,
  ProviderUnclearError,
} from "./providers";
import { type PaymentStatus, paymentStatusesBefore } from "./status";

type PaymentRow = typeof payments.$inferSelect;
export type Payment = PaymentRow & { amountRefunded: number };
export type NewPayment = Pick<
  PaymentRow,
  | "amount"
  | "currency"
  | "orderId"
  | "customerId"
  | "description"
  | "metadata"
  | "successUrl"
  | "cancelUrl"
>;

const CHECKOUT_LIFETIME_MS = 60 * 60 * 1000;
const ENSURE_SESSION_DELAY_SECONDS = 30;

/** The only way to change a status. Returns nothing if someone else got there first. */
async function changeStatus(
  tx: Tx,
  id: string,
  to: PaymentStatus,
  actor: string,
  values: Partial<PaymentRow> = {},
): Promise<PaymentRow | undefined> {
  const [changed] = await tx
    .update(payments)
    .set({ ...values, status: to })
    .where(
      and(
        eq(payments.id, id),
        inArray(payments.status, paymentStatusesBefore(to)),
      ),
    )
    .returning();
  if (!changed) return undefined;
  await tx.insert(timelineEvents).values({
    paymentId: id,
    type: `payment.${to}`,
    actor,
    data: values.failureCode ? { failure_code: values.failureCode } : {},
  });
  return changed;
}

/**
 * Creates a payment and its checkout page. If the provider gives no clear answer, the payment
 * stays `created` and the job `payment.ensure-session` finishes it.
 */
export async function createPayment(
  core: Core,
  input: { apiKeyId: string; idempotency: Idempotency; payment: NewPayment },
): Promise<{ payment: Payment; replayed: boolean }> {
  const { payment } = input;
  const provider = core.providers.forCurrency(payment.currency);
  const newPaymentId = newId("pay");

  // Transaction 1: everything is saved before the provider is called.
  const { id, replayed } = await createOnce(
    core.db,
    input.idempotency,
    newPaymentId,
    async (tx) => {
      if (payment.orderId !== null) {
        const [order] = await tx
          .select({ id: orders.id })
          .from(orders)
          .where(eq(orders.id, payment.orderId));
        if (!order) {
          throw new FairbackError(
            "invalid_request",
            "order_id: there is no such order. Send it with PUT /v1/orders/{id} first.",
          );
        }
      }
      await tx
        .insert(payments)
        .values({ ...payment, id: newPaymentId, provider: provider.name });
      await tx.insert(timelineEvents).values({
        paymentId: newPaymentId,
        type: "payment.created",
        actor: "api",
        data: { api_key_id: input.apiKeyId },
      });
      await core.jobs.send(
        tx,
        "payment.ensure-session",
        { payment_id: newPaymentId },
        { delaySeconds: ENSURE_SESSION_DELAY_SECONDS },
      );
    },
  );
  if (replayed) return { payment: await getPayment(core, id), replayed };

  try {
    await ensureSession(core, id);
  } catch (err) {
    if (!(err instanceof ProviderUnclearError)) throw err;
    core.logger.warn(
      { payment_id: id, err },
      "No clear answer from the provider. The job will try again.",
    );
  }

  return { payment: await getPayment(core, id), replayed };
}

/**
 * Throws if the payment failed before it had a checkout page, mostly because the provider refused
 * it. A payment that failed later is a normal answer.
 */
export function throwIfNoCheckout(payment: Payment) {
  if (payment.status === "failed" && payment.providerSessionId === null) {
    throw new FairbackError(
      "provider_rejected",
      `The payment provider didn't open a checkout page for this payment (${payment.failureCode}).`,
    );
  }
}

/**
 * Gives a `created` payment its checkout page, and does nothing for any other payment. Safe to
 * repeat, because every value comes from the saved row. Throws `ProviderUnclearError` when it
 * should be tried again.
 */
export async function ensureSession(
  core: Core,
  id: string,
  actor: "api" | "reconcile" = "api",
): Promise<void> {
  const [payment] = await core.db
    .select()
    .from(payments)
    .where(eq(payments.id, id));
  if (payment?.status !== "created") return;

  try {
    const checkout = await core.providers.get(payment.provider).createCheckout({
      paymentId: payment.id,
      amount: payment.amount,
      currency: payment.currency,
      description: payment.description,
      successUrl: payment.successUrl,
      cancelUrl: payment.cancelUrl,
      // Never the current time: Stripe refuses a repeated call if any value is different.
      expiresAt: new Date(payment.createdAt.getTime() + CHECKOUT_LIFETIME_MS),
    });
    await core.db.transaction((tx) =>
      changeStatus(tx, id, "pending", actor, {
        providerSessionId: checkout.sessionId,
        checkoutUrl: checkout.url,
        expiresAt: checkout.expiresAt,
      }),
    );
  } catch (err) {
    if (err instanceof ProviderSetupError) {
      core.logger.error(
        { payment_id: id, err },
        "The provider doesn't accept our API key. Check the key and its permissions.",
      );
    }
    if (!(err instanceof ProviderRejectedError)) throw err;
    core.logger.warn({ payment_id: id, err }, "The provider refused a payment");
    await core.db.transaction((tx) =>
      changeStatus(tx, id, "failed", actor, { failureCode: err.code }),
    );
  }
}

/** Safe, because nobody was ever given a link to pay. Does nothing if there is a checkout by now. */
export async function failWithoutCheckout(core: Core, id: string) {
  await core.db.transaction(async (tx) => {
    const [payment] = await tx
      .select({ status: payments.status })
      .from(payments)
      .where(eq(payments.id, id))
      .for("update");
    if (payment?.status !== "created") return;
    await changeStatus(tx, id, "failed", "reconcile", {
      failureCode: "no_checkout_page",
    });
  });
}

/**
 * Asks the provider for the current state of a payment with a checkout page, and applies it. Safe
 * to repeat, and in any order, because the answer never depends on what told us to ask.
 */
export async function syncPayment(
  core: Core,
  payment: PaymentRow,
  actor: "webhook" | "reconcile",
): Promise<void> {
  const { id, provider, providerSessionId } = payment;
  if (providerSessionId === null) throw new Error("There is no checkout yet");
  const found = await core.providers
    .get(provider)
    .getPayment(providerSessionId);
  if (found.status === "pending") return;

  const changed = await core.db.transaction((tx) =>
    changeStatus(tx, id, found.status, actor, {
      providerPaymentId: found.paymentId,
      failureCode: found.failureCode,
      ...(found.status === "succeeded" ? { succeededAt: new Date() } : {}),
    }),
  );
  if (changed?.status === "succeeded" && payment.status !== "pending") {
    core.logger.error(
      { payment_id: id, status_before: payment.status },
      "A payment succeeded after it had already ended. The customer was charged.",
    );
  }
}

/** Reads payments with the sum of their succeeded refunds, newest first. */
async function readPayments(
  { db }: Pick<Core, "db">,
  where: SQL | undefined,
  limit: number,
): Promise<Payment[]> {
  const refunded = db
    .select({
      amount: sql<number>`coalesce(sum(${refunds.amount}), 0)`
        .mapWith(Number)
        .as("refunded"),
    })
    .from(refunds)
    .where(
      and(eq(refunds.paymentId, payments.id), eq(refunds.status, "succeeded")),
    )
    .as("refunded");
  const rows = await db
    .select({ payment: payments, amountRefunded: refunded.amount })
    .from(payments)
    .innerJoinLateral(refunded, sql`true`)
    .where(where)
    .orderBy(desc(payments.createdAt), desc(payments.id))
    .limit(limit);
  return rows.map(({ payment, amountRefunded }) => ({
    ...payment,
    amountRefunded,
  }));
}

export async function getPayment(
  core: Pick<Core, "db">,
  id: string,
): Promise<Payment> {
  const [payment] = await readPayments(core, eq(payments.id, id), 1);
  if (!payment) throw new FairbackError("not_found", "No such payment.");
  return payment;
}

/** One page of payments, newest first. The cursor is the ID of the last payment on the page. */
export async function listPayments(
  core: Pick<Core, "db">,
  options: { status?: PaymentStatus; limit: number; cursor?: string },
): Promise<{ payments: Payment[]; nextCursor: string | null }> {
  const { status, limit, cursor } = options;
  if (cursor !== undefined) {
    const [last] = await core.db
      .select({ id: payments.id })
      .from(payments)
      .where(eq(payments.id, cursor));
    if (!last)
      throw new FairbackError("invalid_request", "cursor: is not valid");
  }
  const found = await readPayments(
    core,
    and(
      status && eq(payments.status, status),
      // Postgres compares the times itself, because a JavaScript date drops the microseconds.
      cursor === undefined
        ? undefined
        : sql`(${payments.createdAt}, ${payments.id}) <
            (SELECT p.created_at, p.id FROM payments p WHERE p.id = ${cursor})`,
    ),
    limit + 1,
  );
  const page = found.slice(0, limit);
  return {
    payments: page,
    nextCursor: found.length > limit ? (page.at(-1)?.id ?? null) : null,
  };
}
