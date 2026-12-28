import { type Db, pingDb } from "@workspace/db";
import { Hono } from "hono";

export type AppDeps = { db: Db };

/** Builds the API without opening a port, so tests can call it directly. */
export function createApp({ db }: AppDeps) {
  const app = new Hono();

  app.get("/healthz", (c) => c.json({ status: "ok" }));

  app.get("/readyz", async (c) => {
    try {
      await pingDb(db);
      return c.json({ status: "ok" });
    } catch {
      return c.json({ status: "database unreachable" }, 503);
    }
  });

  return app;
}
