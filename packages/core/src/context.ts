import type { Db } from "@workspace/db";
import type { Jobs } from "./jobs";
import type { Logger } from "./logger";
import type { Providers } from "./providers";

/** What the core functions work with. Each app creates it once, at startup. */
export type Core = {
  db: Db;
  jobs: Jobs;
  providers: Providers;
  logger: Logger;
};
