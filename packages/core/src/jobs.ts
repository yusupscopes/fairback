import type { Tx } from "@workspace/db";
import { sql } from "drizzle-orm";
import {
  fromDrizzle,
  type JobWithMetadata,
  PgBoss,
  type QueueOptions,
} from "pg-boss";
import type { Logger } from "./logger";

/** What each job needs to know. Only fields that end in `_id` are logged. */
type JobData = {
  "payment.ensure-session": { payment_id: string };
  "webhook.process": { webhook_event_id: number } & (
    | { payment_id: string; session_id: string }
    | { refund_id: string }
  );
  "refund.execute": { refund_id: string };
  "refund-request.run": { refund_request_id: string };
  /** The link sets a password, so it must stay out of the logs. */
  "email.send": { user_id: string; link: string };
  reconcile: Record<string, never>;
  cleanup: Record<string, never>;
};
export type JobName = keyof JobData;
export type JobHandlers = {
  [Name in JobName]: (
    data: JobData[Name],
    run: { isLastTry: boolean },
  ) => Promise<void>;
};

const queues: Record<JobName, QueueOptions> = {
  // The waits double and add up to 16 minutes at most. After 25 minutes a payment without a
  // session fails, so the tries must be over by then.
  "payment.ensure-session": {
    retryLimit: 5,
    retryDelay: 15,
    retryBackoff: true,
    expireInSeconds: 60,
  },
  // Never under 60 seconds between tries: that is how long Stripe gets to finish a refund before we
  // look for it. With the doubling, the tries take 30 to 60 minutes.
  "refund.execute": {
    retryLimit: 5,
    retryDelay: 60,
    retryBackoff: true,
    expireInSeconds: 60,
  },
  // The agent stops after 25 seconds. After the last try, a person decides.
  "refund-request.run": {
    retryLimit: 2,
    retryDelay: 15,
    retryBackoff: true,
    expireInSeconds: 60,
  },
  // The tries take 16 minutes at most, and the link in the email works for an hour. Finished jobs
  // are deleted right away, because whoever reads the link can set the password.
  "email.send": {
    deleteAfterSeconds: 60,
    retryLimit: 5,
    retryDelay: 15,
    retryBackoff: true,
    expireInSeconds: 60,
  },
  // The next run covers a failed one. At worst, 100 calls of 10 seconds, 5 at once, take 200 seconds.
  reconcile: { retryLimit: 0, expireInSeconds: 240 },
  cleanup: { retryLimit: 0, expireInSeconds: 240 },
  // One to two hours of tries. Only a webhook can report a late success, so it waits out an outage.
  "webhook.process": {
    retryLimit: 8,
    retryDelay: 15,
    retryBackoff: true,
    expireInSeconds: 60,
  },
};
/** Cron times, in UTC. */
const schedules: Partial<Record<JobName, string>> = {
  reconcile: "*/5 * * * *",
  cleanup: "0 3 * * *",
};
const jobNames = Object.keys(queues) as JobName[];
const idsIn = (data: object) =>
  Object.fromEntries(
    Object.entries(data).filter(([field]) => field.endsWith("_id")),
  );
const deadLetterOf = (name: JobName) => `${name}.dead`;
const WEEK = 7 * 24 * 60 * 60;

export type JobsOptions = {
  databaseUrl: string;
  logger: Logger;
  /** Only the worker does pg-boss's own upkeep. */
  worker?: boolean;
  pollSeconds?: number;
  /** How often the worker deletes finished jobs that are old enough. */
  sweepSeconds?: number;
};

/** The job queue. This is the only file that knows about pg-boss. */
export function createJobs(options: JobsOptions) {
  const {
    databaseUrl,
    logger,
    worker = false,
    pollSeconds = 2,
    sweepSeconds = 5 * 60,
  } = options;
  // pg-boss keeps its own few connections. If it shared the app's pool, many requests waiting for
  // one idempotency key could use every connection, and block the request that holds the key.
  const boss = new PgBoss({
    connectionString: databaseUrl,
    max: worker ? 4 : 2,
    supervise: worker,
    schedule: worker,
    // pg-boss looks once a minute if a sweep is due. By default, that is once a day.
    superviseIntervalSeconds: Math.min(60, sweepSeconds),
    maintenanceIntervalSeconds: sweepSeconds,
  });
  boss.on("error", (err) => logger.error({ err }, "Job queue error"));

  return {
    /** Creates pg-boss's tables and our queues where they are missing. */
    async start() {
      await boss.start();
      for (const name of jobNames) {
        const deadLetter = deadLetterOf(name);
        const { deleteAfterSeconds = WEEK } = queues[name];
        const settings = { ...queues[name], deleteAfterSeconds, deadLetter };
        await boss.createQueue(deadLetter, { deleteAfterSeconds });
        await boss.createQueue(name, settings);
        // An existing queue keeps its old settings otherwise.
        await boss.updateQueue(deadLetter, { deleteAfterSeconds });
        await boss.updateQueue(name, settings);
      }
    },

    /** Saves a job in the caller's transaction, so the job exists only if the data does. */
    async send<Name extends JobName>(
      tx: Tx,
      name: Name,
      data: JobData[Name],
      { delaySeconds = 0 } = {},
    ) {
      const id = await boss.send(name, data, {
        db: fromDrizzle(tx, sql),
        startAfter: delaySeconds,
      });
      if (!id) throw new Error(`The job ${name} wasn't saved`);
    },

    /** Starts taking jobs. `onDead` runs after a job has used all its tries. */
    async work(
      handlers: Partial<JobHandlers>,
      onDead: Partial<JobHandlers> = {},
    ) {
      const poll = {
        pollingIntervalSeconds: pollSeconds,
        // Otherwise it also waits between jobs that are ready, so 30 a minute at most.
        burstWhenBatchFull: true,
      };
      const workOn = async <Name extends JobName>(name: Name) => {
        const handler = handlers[name];
        if (!handler) return;
        const logOf = (data: JobData[Name]) =>
          logger.child({ ...idsIn(data), queue: name });
        // The metadata holds the number of tries.
        const options = { ...poll, includeMetadata: true } as const;
        const run = async ([job]: JobWithMetadata<JobData[Name]>[]) => {
          if (!job) return;
          const isLastTry = job.retryCount >= job.retryLimit;
          try {
            await handler(job.data, { isLastTry });
          } catch (err) {
            logOf(job.data).warn({ err }, "Job try failed");
            throw err;
          }
        };
        await boss.work(name, options, run);
        await boss.work<JobData[Name]>(
          deadLetterOf(name),
          poll,
          async ([job]) => {
            if (!job) return;
            logOf(job.data).error("Job ran out of retries");
            await onDead[name]?.(job.data, { isLastTry: true });
          },
        );
      };
      for (const name of jobNames) {
        await workOn(name);
        const cron = schedules[name];
        if (cron && handlers[name]) await boss.schedule(name, cron, {});
      }
    },

    /** Stops taking jobs, and gives running ones up to 30 seconds to finish. */
    stop: () => boss.stop({ graceful: true, timeout: 30_000 }),
  };
}

export type Jobs = ReturnType<typeof createJobs>;
