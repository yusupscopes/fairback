import {
  authRateLimits,
  idempotencyKeys,
  rateLimits,
  sessions,
} from "@workspace/db";
import { lt, sql } from "drizzle-orm";
import { nowInUtc } from "./accounts";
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
  // The same for sign-in attempts. Better Auth counts in milliseconds.
  await db
    .delete(authRateLimits)
    .where(
      lt(
        authRateLimits.lastRequest,
        sql`extract(epoch FROM now() - interval '1 day') * 1000`,
      ),
    );
  // Better Auth only deletes one if its browser comes back. Each holds an IP address.
  await db.delete(sessions).where(lt(sessions.expiresAt, nowInUtc));
}
