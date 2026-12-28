import { randomBytes } from "node:crypto";
import { Client } from "pg";
import { inject } from "vitest";
import { createDb } from "./client";

declare module "vitest" {
  interface ProvidedContext {
    /** Set by vitest.global-setup.ts. */
    postgresUrl: string;
    templateDatabase: string;
  }
}

/** Creates an empty, migrated database for one test file. Call `close()` in `afterAll`. */
export async function createTestDb() {
  const adminUrl = inject("postgresUrl");
  const name = `test_${randomBytes(8).toString("hex")}`;
  const admin = new Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(
    `CREATE DATABASE ${name} TEMPLATE ${inject("templateDatabase")}`,
  );
  await admin.end();

  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  const db = createDb(url.href);
  return { db, url: url.href, close: () => db.$client.end() };
}
