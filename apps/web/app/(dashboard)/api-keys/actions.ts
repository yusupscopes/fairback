"use server";

import { createApiKey, revokeApiKey } from "@workspace/core";
import { apiKeyId, newApiKeyForm } from "@workspace/db/validation";
import { revalidatePath } from "next/cache";
import { safeAction } from "@/lib/safe-action";

/** The only time anyone sees the key. We save its hash. */
export const createApiKeyAction = safeAction(
  newApiKeyForm,
  async ({ name }, { core }) => {
    const { key } = await createApiKey(core.db, name);
    revalidatePath("/", "layout");
    return { name, secret: key };
  },
);

export const revokeApiKeyAction = safeAction(
  apiKeyId,
  async ({ id }, { core }) => {
    await revokeApiKey(core.db, id);
    revalidatePath("/", "layout");
    return "The key is revoked. The next request with it is refused.";
  },
);
