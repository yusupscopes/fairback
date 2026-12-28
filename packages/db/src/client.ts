import { drizzle } from "drizzle-orm/node-postgres";
import { Pool, type QueryConfig } from "pg";
import * as schema from "./schema";

/** Opens a pool of connections. Close it with `db.$client.end()`. */
export function createDb(url: string) {
  const pool = new Pool({
    connectionString: url,
    connectionTimeoutMillis: 5_000,
  });
  // Without a listener, a dropped idle connection would crash the process. The pool replaces it.
  pool.on("error", (error) =>
    console.error("Postgres connection lost:", error.message),
  );
  return drizzle({ client: pool, schema });
}

export type Db = ReturnType<typeof createDb>;
/** An open transaction. */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** Fails unless the database answers in time, also when it accepts connections but never replies. */
export async function pingDb(db: Db, timeoutMs = 2_000) {
  // `query_timeout` makes the pool drop a stuck connection. @types/pg doesn't list it here.
  const query: QueryConfig & { query_timeout: number } = {
    text: "SELECT 1",
    query_timeout: timeoutMs,
  };
  // The race also covers the time spent waiting for a connection.
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("The database didn't answer in time")),
      timeoutMs,
    );
  });
  try {
    await Promise.race([db.$client.query(query), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
