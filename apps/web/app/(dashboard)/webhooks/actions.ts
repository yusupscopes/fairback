"use server";

import { processWebhookAgain } from "@workspace/core";
import { webhookId } from "@workspace/db/validation";
import { revalidatePath } from "next/cache";
import { safeAction } from "@/lib/safe-action";

export const processWebhookAgainAction = safeAction(
  webhookId,
  async ({ id }, { core }) => {
    await processWebhookAgain(core, id);
    revalidatePath("/", "layout");
    return "The event is being processed again.";
  },
);
