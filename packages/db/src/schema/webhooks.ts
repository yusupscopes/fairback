import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  unique,
} from "drizzle-orm/pg-core";
import { timestamptz } from "./columns";

export const webhookEvents = pgTable(
  "webhook_events",
  {
    id: bigint("id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    provider: text("provider").notNull(),
    dedupeKey: text("dedupe_key").notNull(),
    eventType: text("event_type").notNull(),
    payload: jsonb("payload").notNull(),
    status: text("status", {
      enum: ["received", "processed", "ignored", "failed"],
    })
      .notNull()
      .default("received"),
    error: text("error"),
    tries: integer("tries").notNull().default(0),
    lastTryAt: timestamptz("last_try_at"),
    receivedAt: timestamptz("received_at").notNull().defaultNow(),
    processedAt: timestamptz("processed_at"),
  },
  (t) => [
    unique().on(t.provider, t.dedupeKey),
    check(
      "webhook_events_status_check",
      sql`${t.status} IN ('received', 'processed', 'ignored', 'failed')`,
    ),
    // The dashboard counts them on every view, and almost none fail.
    index("webhook_events_failed_idx")
      .on(t.id)
      .where(sql`${t.status} = 'failed'`),
  ],
);
