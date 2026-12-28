import type { payments } from "@workspace/db";

export type PaymentStatus = (typeof payments.$inferSelect)["status"];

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
