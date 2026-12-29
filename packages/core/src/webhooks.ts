import { payments, webhookEvents } from "@workspace/db";
import { and, eq, sql } from "drizzle-orm";
import type { Core } from "./context";
import { FairbackError } from "./errors";
import type { JobHandlers } from "./jobs";
import { syncPayment } from "./payments";
import {
  type ProviderName,
  ProviderRejectedError,
  ProviderUnclearError,
} from "./providers";

/** The data of a `webhook.process` job. */
export type WebhookJob = Parameters<JobHandlers["webhook.process"]>[0];

class CheckoutNotSavedError extends Error {
  override name = "CheckoutNotSavedError";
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
  const { id, type, payload, checkout } = webhook;

  await core.db.transaction(async (tx) => {
    const [event] = await tx
      .insert(webhookEvents)
      .values({
        provider,
        dedupeKey: id,
        eventType: type,
        payload,
        ...(checkout ? {} : { status: "ignored", processedAt: sql`now()` }),
      })
      .onConflictDoNothing()
      .returning({ id: webhookEvents.id });
    if (!event || !checkout) return;
    await core.jobs.send(tx, "webhook.process", {
      webhook_event_id: event.id,
      payment_id: checkout.paymentId,
      session_id: checkout.sessionId,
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
    const status = await applyWebhook(core, job);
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

/** The webhook only says which payment to look at. What happened to it comes from the provider. */
async function applyWebhook(
  core: Core,
  { webhook_event_id, payment_id, session_id }: WebhookJob,
): Promise<"processed" | "ignored"> {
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
    throw new CheckoutNotSavedError("The payment's checkout isn't saved yet");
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

/** The dashboard shows this text, so it only holds messages that we wrote ourselves. */
const describe = (error: unknown) =>
  error instanceof ProviderUnclearError ||
  error instanceof ProviderRejectedError ||
  error instanceof CheckoutNotSavedError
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
