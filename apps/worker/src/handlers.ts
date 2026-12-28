import { type Core, ensureSession, type JobHandlers } from "@workspace/core";

/** What each job does. The rules themselves live in `packages/core`. */
export const createHandlers = (core: Core): JobHandlers => ({
  "payment.ensure-session": ({ payment_id }) => ensureSession(core, payment_id),
});
