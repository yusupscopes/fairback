import "server-only";
import {
  type Core,
  FairbackError,
  ProviderRejectedError,
  ProviderSetupError,
  ProviderUnclearError,
} from "@workspace/core";
import type { z } from "zod";
import { getServer } from "./server";
import { requireUser, type User } from "./session";

export type ActionResult<T> =
  | { ok: true; data: T }
  | { ok: false; message: string };

/**
 * Wraps every server action. Anyone can call an action, with any input, so it checks the session
 * first, and then the input. The person sees our own messages, and never the details of an
 * unexpected error.
 */
export function safeAction<Schema extends z.ZodType, T>(
  schema: Schema,
  run: (
    input: z.output<Schema>,
    context: { core: Core; user: User },
  ) => Promise<T>,
) {
  return async (input: z.input<Schema>): Promise<ActionResult<T>> => {
    const user = await requireUser();
    const parsed = schema.safeParse(input);
    if (!parsed.success) {
      const [problem] = parsed.error.issues;
      return { ok: false, message: problem?.message ?? "Check the form." };
    }
    const { core } = await getServer();
    try {
      return { ok: true, data: await run(parsed.data, { core, user }) };
    } catch (err) {
      const message = explain(err);
      if (message) return { ok: false, message };
      core.logger.error({ err, user_id: user.id }, "A dashboard action failed");
      return {
        ok: false,
        message: "Something went wrong on our side. Try again.",
      };
    }
  };
}

/** Every action that asks Stripe only looks something up, so "nothing was sent" is always true. */
function explain(err: unknown): string | undefined {
  if (err instanceof FairbackError) return err.message;
  if (err instanceof ProviderSetupError)
    return "Stripe doesn't accept our API key. Someone has to check the key. Nothing was sent.";
  if (err instanceof ProviderUnclearError)
    return "Stripe didn't answer. Nothing was sent. Try again in a minute.";
  if (err instanceof ProviderRejectedError)
    return `Stripe refused to look this up (${err.code}). Nothing was sent.`;
}
