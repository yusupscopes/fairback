import {
  type Core,
  cleanup,
  ensureSession,
  executeRefund,
  getUserEmail,
  giveUpRefund,
  giveUpRefundRequest,
  type JobHandlers,
  markWebhookFailed,
  processWebhook,
  type RefundAgent,
  reconcile,
  runRefundRequest,
} from "@workspace/core";
import type { Mailer } from "./emails";

/** What each job does. The rules themselves live in `packages/core`. */
export const createHandlers = (
  core: Core,
  mailer: Mailer,
  agent: RefundAgent,
): JobHandlers => ({
  "payment.ensure-session": ({ payment_id }) => ensureSession(core, payment_id),
  "webhook.process": (job) => processWebhook(core, job),
  "refund.execute": ({ refund_id }, run) => executeRefund(core, refund_id, run),
  "refund-request.run": ({ refund_request_id }, run) =>
    runRefundRequest(core, agent, refund_request_id, run),
  "email.send": async ({ user_id, link }) => {
    const to = await getUserEmail(core, user_id);
    if (to) await mailer.sendPasswordLink({ to, link });
  },
  reconcile: () => reconcile(core),
  cleanup: () => cleanup(core),
});

/** What happens after a job has used all its tries. */
export const createDeadHandlers = (core: Core): Partial<JobHandlers> => ({
  "webhook.process": (job) => markWebhookFailed(core, job),
  "refund.execute": ({ refund_id }) => giveUpRefund(core, refund_id),
  "refund-request.run": ({ refund_request_id }) =>
    giveUpRefundRequest(core, refund_request_id),
});
