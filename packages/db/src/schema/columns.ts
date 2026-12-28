import { sql } from "drizzle-orm";
import { bigint, timestamp } from "drizzle-orm/pg-core";

/** A date and time with its time zone. */
export const timestamptz = (name: string) =>
  timestamp(name, { withTimezone: true });

/** Whole cents. A JavaScript number is exact up to about 90 trillion dollars in cents. */
export const cents = (name: string) => bigint(name, { mode: "number" });

export const createdAt = () => timestamptz("created_at").notNull().defaultNow();

/** Drizzle sets this on every update, using the database's clock. */
export const updatedAt = () =>
  timestamptz("updated_at")
    .notNull()
    .defaultNow()
    .$onUpdate(() => sql`now()`);
