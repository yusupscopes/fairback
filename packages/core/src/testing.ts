import { createTestDb } from "@workspace/db/testing";
import { createJobs } from "./jobs";
import { createLogger } from "./logger";
import { createFakeProvider, createProviders } from "./providers";

/** Everything the core functions need, with a real Postgres and the fake provider. */
export async function createTestCore() {
  const { db, url, close } = await createTestDb();
  const logs: string[] = [];
  const logger = createLogger("test", { write: (line) => logs.push(line) });
  const jobs = createJobs({ databaseUrl: url, logger });
  await jobs.start();
  const fake = createFakeProvider();
  const providers = createProviders([fake], { USD: "fake" });

  return {
    core: { db, jobs, logger, providers },
    fake,
    logs,
    url,
    close: async () => {
      await jobs.stop();
      await close();
    },
  };
}

export type TestCore = Awaited<ReturnType<typeof createTestCore>>;
