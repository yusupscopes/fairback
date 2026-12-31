"use server";

import {
  checkRefund,
  markRefundFailed,
  type Refund,
  retryRefund,
} from "@workspace/core";
import { formatDollars } from "@workspace/core/money";
import { refundDecision, refundId } from "@workspace/db/validation";
import { revalidatePath } from "next/cache";
import { safeAction } from "@/lib/safe-action";

/** What Stripe says about the refund, for when it did have an answer. */
function stripeSays({ status }: Refund) {
  if (status === "succeeded")
    return "Stripe has this refund. The customer gets the money.";
  if (status === "failed")
    return "Stripe says that this refund failed. The amount can be refunded again.";
  return "Stripe is working on this refund.";
}

export const checkRefundAction = safeAction(
  refundId,
  async ({ id }, { core, user }) => {
    const refund = await checkRefund(core, id, user.id);
    revalidatePath("/", "layout");
    return refund.status === "needs_review"
      ? "Still unclear. Stripe shows no refund yet."
      : stripeSays(refund);
  },
);

export const retryRefundAction = safeAction(
  refundDecision,
  async ({ id }, { core, user }) => {
    const refund = await retryRefund(core, id, user.id);
    revalidatePath("/", "layout");
    return refund.status === "processing" && refund.providerRefundId === null
      ? `The refund of ${formatDollars(refund.amount)} is sent again.`
      : stripeSays(refund);
  },
);

export const markRefundFailedAction = safeAction(
  refundDecision,
  async ({ id }, { core, user }) => {
    const refund = await markRefundFailed(core, id, user.id);
    revalidatePath("/", "layout");
    return refund.failureCode === "marked_as_failed"
      ? `Marked as failed. ${formatDollars(refund.amount)} can be refunded again.`
      : stripeSays(refund);
  },
);
