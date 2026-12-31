import { createDb } from "@workspace/db";
import type { Core } from "./context";
import type { BaseEnv } from "./env";
import { createJobs } from "./jobs";
import { createLogger } from "./logger";
import {
  createFakeProvider,
  createProviders,
  createStripeProvider,
} from "./providers";

/** Connects one app to the database, the job queue and the providers. */
export async function createCore(
  app: "api" | "worker" | "web",
  env: BaseEnv & { STRIPE_WEBHOOK_SECRET?: string },
): Promise<Core> {
  const logger = createLogger(app);
  const jobs = createJobs({
    databaseUrl: env.DATABASE_URL,
    logger,
    worker: app === "worker",
  });
  await jobs.start();
  return {
    db: createDb(env.DATABASE_URL),
    jobs,
    logger,
    providers: createProviders([
      createStripeProvider(env.STRIPE_SECRET_KEY, {
        webhookSecret: env.STRIPE_WEBHOOK_SECRET,
      }),
      ...(env.ENABLE_FAKE_PROVIDER ? [createFakeProvider()] : []),
    ]),
  };
}
