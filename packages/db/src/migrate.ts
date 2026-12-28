import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { createDb } from "./client";

const migrationsFolder = fileURLToPath(
  new URL("../migrations", import.meta.url),
);

/** Applies every migration that hasn't run yet. */
export async function runMigrations(url: string) {
  const db = createDb(url);
  try {
    await migrate(db, { migrationsFolder });
  } finally {
    await db.$client.end();
  }
}
