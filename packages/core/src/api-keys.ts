import { createHash, randomBytes } from "node:crypto";
import { apiKeys, type Db } from "@workspace/db";
import { and, desc, eq, isNull, lt, or, sql } from "drizzle-orm";
import { newId } from "./ids";

const hashKey = (key: string) => createHash("sha256").update(key).digest("hex");

/** Returns the key itself, which is shown once. Only its hash is saved. */
export async function createApiKey(db: Db, name: string) {
  const id = newId("key");
  const key = `fb_test_${randomBytes(32).toString("base64url")}`;
  await db
    .insert(apiKeys)
    .values({ id, name, keyHash: hashKey(key), lastFour: key.slice(-4) });
  return { id, key };
}

/** Newest first, also the revoked ones. */
export const listApiKeys = (db: Db) =>
  db
    .select({
      id: apiKeys.id,
      name: apiKeys.name,
      lastFour: apiKeys.lastFour,
      createdAt: apiKeys.createdAt,
      lastUsedAt: apiKeys.lastUsedAt,
      revokedAt: apiKeys.revokedAt,
    })
    .from(apiKeys)
    .orderBy(desc(apiKeys.createdAt), desc(apiKeys.id));
export type ApiKey = Awaited<ReturnType<typeof listApiKeys>>[number];

/** The next request with this key is refused. A revoked key can't come back. */
export async function revokeApiKey(db: Db, id: string): Promise<void> {
  await db
    .update(apiKeys)
    .set({ revokedAt: sql`now()` })
    .where(and(eq(apiKeys.id, id), isNull(apiKeys.revokedAt)));
}

/** Finds the ID of a key that exists and isn't revoked, and remembers that it was used. */
export async function checkApiKey(
  db: Db,
  key: string,
): Promise<string | undefined> {
  const [found] = await db
    .select({ id: apiKeys.id })
    .from(apiKeys)
    .where(and(eq(apiKeys.keyHash, hashKey(key)), isNull(apiKeys.revokedAt)));
  if (!found) return undefined;

  // Once a minute is enough, and saves a write on every request.
  await db
    .update(apiKeys)
    .set({ lastUsedAt: sql`now()` })
    .where(
      and(
        eq(apiKeys.id, found.id),
        or(
          isNull(apiKeys.lastUsedAt),
          lt(apiKeys.lastUsedAt, sql`now() - interval '1 minute'`),
        ),
      ),
    );
  return found.id;
}
