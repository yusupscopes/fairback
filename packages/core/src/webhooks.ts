import { payments, refunds, webhookEvents } from "@workspace/db";
import { and, eq, sql } from "drizzle-orm";
import type { Core } from "./context";
import { FairbackError } from "./errors";
import type { JobHandlers } from "./jobs";
import { syncPayment } from "./payments";
import {
  type ProviderName,
  ProviderRejectedError,
  ProviderUnclearError,
  type WebhookSubject,
} from "./providers";
import { syncRefundById } from "./refunds";

/** The data of a `webhook.process` job. */
export type WebhookJob = Parameters<JobHandlers["webhook.process"]>[0];

/** The webhook was faster than what it is about. A later try works. */
class TooEarlyError extends Error {
  override name = "TooEarlyError";
}

/**
 * Saves a webhook and its job in one transaction, so neither can be lost without the other. An
 * event that is already saved changes nothing.
 */
export async function receiveWebhook(
  core: Core,
  provider: ProviderName,
  rawBody: Uint8Array,
  signature: string,
): Promise<void> {
  const webhook = core.providers
    .get(provider)
    .verifyWebhook(rawBody, signature);
  if (!webhook) {
    throw new FairbackError(
      "unauthorized",
      "The webhook's signature is missing or wrong.",
    );
  }
  const { id, type, payload, refund } = webhook;
  if (refund?.refundId === null) {
    core.logger.warn(
      { event_id: id, event_type: type },
      "Ignored a refund that was made outside Fairback, such as in Stripe's dashboard",
    );
  }
  const about = jobAbout(webhook);

  await core.db.transaction(async (tx) => {
    const [event] = await tx
      .insert(webhookEvents)
      .values({
        provider,
        dedupeKey: id,
        eventType: type,
        payload,
        ...(about ? {} : { status: "ignored", processedAt: sql`now()` }),
      })
      .onConflictDoNothing()
      .returning({ id: webhookEvents.id });
    if (!event || !about) return;
    await core.jobs.send(tx, "webhook.process", {
      webhook_event_id: event.id,
      ...about,
    });
  });
}

/** The IDs a job needs. Nothing for an event that Fairback doesn't use. */
const jobAbout = ({ checkout, refund }: WebhookSubject) =>
  checkout
    ? { payment_id: checkout.paymentId, session_id: checkout.sessionId }
    : refund?.refundId
      ? { refund_id: refund.refundId }
      : undefined;

/**
 * "Process again" for a failed webhook. Safe to repeat, because handling one only asks the provider
 * what is true now. Does nothing for a webhook that hasn't failed.
 */
export async function processWebhookAgain(
  core: Core,
  id: number,
): Promise<void> {
  await core.db.transaction(async (tx) => {
    const [event] = await tx
      .update(webhookEvents)
      .set({ status: "received", error: null, tries: 0 })
      .where(and(eq(webhookEvents.id, id), eq(webhookEvents.status, "failed")))
      .returning();
    if (!event) return;
    const about = jobAbout(
      core.providers
        .get(event.provider as ProviderName)
        .readWebhook(event.payload),
    );
    if (!about) throw new Error("A failed webhook is always about something");
    await core.jobs.send(tx, "webhook.process", {
      webhook_event_id: id,
      ...about,
    });
  });
}

/** Handles one saved webhook. If it throws, the job tries again later. */
export async function processWebhook(
  core: Core,
  job: WebhookJob,
): Promise<void> {
  const thisEvent = eq(webhookEvents.id, job.webhook_event_id);
  await core.db
    .update(webhookEvents)
    .set({ tries: sql`${webhookEvents.tries} + 1`, lastTryAt: sql`now()` })
    .where(thisEvent);
  try {
    const status = await ("refund_id" in job
      ? applyRefundWebhook(core, job)
      : applyCheckoutWebhook(core, job));
    await core.db
      .update(webhookEvents)
      .set({ status, error: null, processedAt: sql`now()` })
      .where(thisEvent);
  } catch (error) {
    await core.db
      .update(webhookEvents)
      .set({ error: describe(error) })
      .where(thisEvent);
    throw error;
  }
}

type Outcome = "processed" | "ignored";

/** The webhook only says which payment to look at. What happened to it comes from the provider. */
async function applyCheckoutWebhook(
  core: Core,
  {
    webhook_event_id,
    payment_id,
    session_id,
  }: Extract<WebhookJob, { payment_id: string }>,
): Promise<Outcome> {
  const [found] = await core.db
    .select({ payment: payments })
    .from(webhookEvents)
    .innerJoin(payments, eq(payments.provider, webhookEvents.provider))
    .where(
      and(eq(webhookEvents.id, webhook_event_id), eq(payments.id, payment_id)),
    );
  // Another app on the same Stripe account.
  if (!found) return "ignored";

  const { payment } = found;
  if (payment.status === "created") {
    throw new TooEarlyError("The payment's checkout isn't saved yet");
  }
  if (payment.providerSessionId !== session_id) {
    core.logger.warn(
      { payment_id, webhook_event_id },
      "Ignored a webhook for a checkout that this payment doesn't have",
    );
    return "ignored";
  }
  await syncPayment(core, payment, "webhook");
  return "processed";
}

/** The same for a refund. */
async function applyRefundWebhook(
  core: Core,
  { webhook_event_id, refund_id }: Extract<WebhookJob, { refund_id: string }>,
): Promise<Outcome> {
  const [found] = await core.db
    .select({ id: refunds.id })
    .from(webhookEvents)
    .innerJoin(payments, eq(payments.provider, webhookEvents.provider))
    .innerJoin(refunds, eq(refunds.paymentId, payments.id))
    .where(
      and(eq(webhookEvents.id, webhook_event_id), eq(refunds.id, refund_id)),
    );
  // Another database that uses the same Stripe account, such as the one on another computer.
  if (!found) return "ignored";
  if (!(await syncRefundById(core, refund_id, "webhook"))) {
    throw new TooEarlyError("The provider doesn't show the refund yet");
  }
  return "processed";
}

/** The dashboard shows this text, so it only holds messages that we wrote ourselves. */
const describe = (error: unknown) =>
  error instanceof ProviderUnclearError ||
  error instanceof ProviderRejectedError ||
  error instanceof FairbackError ||
  error instanceof TooEarlyError
    ? error.message
    : "Unexpected error. The worker's log has the details.";

/** For an event whose job has used all its tries. */
export async function markWebhookFailed(
  core: Core,
  { webhook_event_id }: WebhookJob,
): Promise<void> {
  await core.db
    .update(webhookEvents)
    .set({ status: "failed" })
    .where(
      and(
        eq(webhookEvents.id, webhook_event_id),
        eq(webhookEvents.status, "received"),
      ),
    );
}
