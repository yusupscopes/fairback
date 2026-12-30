import {
  type Core,
  cleanup,
  ensureSession,
  executeRefund,
  giveUpRefund,
  type JobHandlers,
  markWebhookFailed,
  processWebhook,
  reconcile,
} from "@workspace/core";

/** What each job does. The rules themselves live in `packages/core`. */
export const createHandlers = (core: Core): JobHandlers => ({
  "payment.ensure-session": ({ payment_id }) => ensureSession(core, payment_id),
  "webhook.process": (job) => processWebhook(core, job),
  "refund.execute": ({ refund_id }, run) => executeRefund(core, refund_id, run),
  reconcile: () => reconcile(core),
  cleanup: () => cleanup(core),
});

/** What happens after a job has used all its tries. */
export const createDeadHandlers = (core: Core): Partial<JobHandlers> => ({
  "webhook.process": (job) => markWebhookFailed(core, job),
  "refund.execute": ({ refund_id }) => giveUpRefund(core, refund_id),
});
