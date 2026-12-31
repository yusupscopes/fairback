"use server";

import { createRefund, FairbackError, hashRequest } from "@workspace/core";
import { formatDollars } from "@workspace/core/money";
import { refundForm } from "@workspace/db/validation";
import { revalidatePath } from "next/cache";
import { safeAction } from "@/lib/safe-action";

export const createRefundAction = safeAction(
  refundForm,
  async ({ requestId, ...refund }, { core, user }) => {
    try {
      const { refund: created } = await createRefund(core, {
        userId: user.id,
        idempotency: {
          key: `dashboard:${user.id}:${requestId}`,
          requestHash: hashRequest(
            "refund",
            refund.paymentId,
            JSON.stringify(refund),
          ),
        },
        refund,
      });
      revalidatePath("/", "layout");
      return `The refund of ${formatDollars(created.amount)} is on its way.`;
    } catch (error) {
      if (
        error instanceof FairbackError &&
        error.code === "idempotency_key_reused"
      ) {
        throw new FairbackError(
          error.code,
          "An earlier press already made this refund, with other values. Close this and look at the list of refunds.",
        );
      }
      throw error;
    }
  },
);
