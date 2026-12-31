import { users } from "@workspace/db";
import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import type { Core } from "./context";

/** Better Auth's tables have times without a time zone, and it writes them in UTC. */
export const nowInUtc = sql`(now() AT TIME ZONE 'utc')`;

/**
 * Queues the email with a link to set a password. Does nothing if this person got one less than a
 * minute ago: that link still works.
 */
export async function sendPasswordEmail(
  { db, jobs }: Pick<Core, "db" | "jobs">,
  { userId, url }: { userId: string; url: string },
): Promise<void> {
  await db.transaction(async (tx) => {
    const [mayGetOne] = await tx
      .update(users)
      .set({ passwordEmailSentAt: nowInUtc })
      .where(
        and(
          eq(users.id, userId),
          or(
            isNull(users.passwordEmailSentAt),
            lt(
              users.passwordEmailSentAt,
              sql`${nowInUtc} - interval '1 minute'`,
            ),
          ),
        ),
      )
      .returning({ id: users.id });
    if (mayGetOne) {
      await jobs.send(tx, "email.send", { user_id: userId, link: url });
    }
  });
}

/** Returns nothing if the account was deleted. */
export async function getUserEmail(
  { db }: Pick<Core, "db">,
  userId: string,
): Promise<string | undefined> {
  const [user] = await db
    .select({ email: users.email })
    .from(users)
    .where(eq(users.id, userId));
  return user?.email;
}
