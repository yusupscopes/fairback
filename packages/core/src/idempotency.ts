import { createHash } from "node:crypto";
import { type Db, idempotencyKeys, type Tx } from "@workspace/db";
import { eq } from "drizzle-orm";
import { FairbackError } from "./errors";

export type Idempotency = { key: string; requestHash: string };

/** Two requests are the same if their method, path and body are the same. */
export const hashRequest = (method: string, path: string, body: string) =>
  createHash("sha256").update(`${method}\n${path}\n${body}`).digest("hex");

/**
 * Saves the key and the new row in one transaction, so a key never exists without its row.
 * For a repeated request it creates nothing and returns the ID of the first one.
 */
export function createOnce(
  db: Db,
  { key, requestHash }: Idempotency,
  newResourceId: string,
  create: (tx: Tx) => Promise<void>,
): Promise<{ id: string; replayed: boolean }> {
  return db.transaction(async (tx) => {
    // If another transaction has just inserted this key, Postgres waits here until it ends.
    const inserted = await tx
      .insert(idempotencyKeys)
      .values({ key, requestHash, resourceId: newResourceId })
      .onConflictDoNothing()
      .returning({ key: idempotencyKeys.key });
    if (inserted.length > 0) {
      await create(tx);
      return { id: newResourceId, replayed: false };
    }

    const [existing] = await tx
      .select()
      .from(idempotencyKeys)
      .where(eq(idempotencyKeys.key, key));
    if (!existing) throw new Error("The idempotency key was just deleted");
    if (existing.requestHash !== requestHash) {
      throw new FairbackError(
        "idempotency_key_reused",
        "This Idempotency-Key was already used for a different request.",
      );
    }
    return { id: existing.resourceId, replayed: true };
  });
}
