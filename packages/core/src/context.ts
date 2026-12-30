import type { Db } from "@workspace/db";
import type { Jobs } from "./jobs";
import type { Logger } from "./logger";
import { ProviderSetupError, type Providers } from "./providers";

/** What the core functions work with. Each app creates it once, at startup. */
export type Core = {
  db: Db;
  jobs: Jobs;
  providers: Providers;
  logger: Logger;
};

/** Logs an error if the provider refused our API key, because someone has to fix that. */
export function reportBadKey(
  { logger }: Pick<Core, "logger">,
  about: { payment_id: string } | { refund_id: string },
  err: unknown,
) {
  if (!(err instanceof ProviderSetupError)) return;
  logger.error(
    { ...about, err },
    "The provider doesn't accept our API key. Check the key and its permissions.",
  );
}
