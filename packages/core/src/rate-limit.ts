import { type Db, rateLimits } from "@workspace/db";
import { sql } from "drizzle-orm";

const REQUESTS_PER_MINUTE = 100;

/**
 * Counts one request. Returns the seconds to wait if the key is over its limit, or 0 if it isn't.
 * The count is in Postgres, so all API servers share it.
 */
export async function countRequest(db: Db, apiKeyId: string): Promise<number> {
  const [row] = await db
    .insert(rateLimits)
    .values({ apiKeyId, windowStart: sql`date_trunc('minute', now())` })
    .onConflictDoUpdate({
      target: [rateLimits.apiKeyId, rateLimits.windowStart],
      set: { count: sql`${rateLimits.count} + 1` },
    })
    .returning({
      count: rateLimits.count,
      secondsLeft: sql`ceil(60 - extract(second FROM now()))`.mapWith(Number),
    });
  if (!row) throw new Error("The request wasn't counted");
  return row.count > REQUESTS_PER_MINUTE ? Math.max(1, row.secondsLeft) : 0;
}
