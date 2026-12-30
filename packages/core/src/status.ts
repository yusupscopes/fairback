import type { payments, refunds } from "@workspace/db";

export type PaymentStatus = (typeof payments.$inferSelect)["status"];
export type RefundStatus = (typeof refunds.$inferSelect)["status"];

/** For each status, the statuses it may follow. See SPEC.md section 7. */
const paymentStatusBefore: Record<PaymentStatus, readonly PaymentStatus[]> = {
  created: [],
  pending: ["created"],
  // From failed or expired is a late success: money that was taken must never be hidden.
  succeeded: ["pending", "failed", "expired"],
  failed: ["created", "pending"],
  expired: ["pending"],
};

export const paymentStatusesBefore = (to: PaymentStatus) => [
  ...paymentStatusBefore[to],
];

export const canChangePayment = (from: PaymentStatus, to: PaymentStatus) =>
  paymentStatusBefore[to].includes(from);

/** For each status, the statuses it may follow. See SPEC.md section 8. */
const refundStatusBefore: Record<RefundStatus, readonly RefundStatus[]> = {
  pending: [],
  processing: ["pending", "needs_review"],
  // From failed is rare: we gave up on it, but the provider paid it after all.
  succeeded: ["processing", "needs_review", "failed"],
  // From succeeded is rare: the bank returns the money later.
  failed: ["processing", "needs_review", "succeeded"],
  needs_review: ["processing"],
};

export const refundStatusesBefore = (to: RefundStatus) => [
  ...refundStatusBefore[to],
];

export const canChangeRefund = (from: RefundStatus, to: RefundStatus) =>
  refundStatusBefore[to].includes(from);
