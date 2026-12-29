import { idempotencyKeys, rateLimits } from "@workspace/db";
import { lt, sql } from "drizzle-orm";
import type { Core } from "./context";

/** Deletes rows that no longer do anything. */
export async function cleanup({ db }: Pick<Core, "db">): Promise<void> {
  await db
    .delete(idempotencyKeys)
    .where(lt(idempotencyKeys.createdAt, sql`now() - interval '30 days'`));
  // Only the current minute counts. The rest is kept for a day, to look into a problem.
  await db
    .delete(rateLimits)
    .where(lt(rateLimits.windowStart, sql`now() - interval '1 day'`));
}
