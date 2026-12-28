import { createLogger } from "@workspace/core";
import { baseEnv, loadEnv } from "@workspace/core/env";
import { createDb } from "@workspace/db";

const env = loadEnv(baseEnv);
const logger = createLogger("worker");
const db = createDb(env.DATABASE_URL);

await db.$client.query("SELECT 1");
logger.info("Worker ready");

// There are no jobs yet, so this keeps the process running. pg-boss replaces it in Phase 1.
setInterval(() => {}, 60_000);
