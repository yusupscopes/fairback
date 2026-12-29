import {
  type Core,
  cleanup,
  ensureSession,
  type JobHandlers,
  markWebhookFailed,
  processWebhook,
  reconcile,
} from "@workspace/core";

/** What each job does. The rules themselves live in `packages/core`. */
export const createHandlers = (core: Core): JobHandlers => ({
  "payment.ensure-session": ({ payment_id }) => ensureSession(core, payment_id),
  "webhook.process": (job) => processWebhook(core, job),
  reconcile: () => reconcile(core),
  cleanup: () => cleanup(core),
});

/** What happens after a job has used all its tries. */
export const createDeadHandlers = (core: Core): Partial<JobHandlers> => ({
  "webhook.process": (job) => markWebhookFailed(core, job),
});
