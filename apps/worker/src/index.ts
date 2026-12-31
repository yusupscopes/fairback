import { createCore } from "@workspace/core";
import { baseEnv, loadEnv } from "@workspace/core/env";
import { Resend } from "resend";
import { z } from "zod";
import { createMailer } from "./emails";
import { createDeadHandlers, createHandlers } from "./handlers";

const env = loadEnv(
  baseEnv
    .extend({
      RESEND_API_KEY: z.string().optional(),
      EMAIL_FROM: z.string().optional(),
    })
    .refine((all) => !all.RESEND_API_KEY || all.EMAIL_FROM, {
      path: ["EMAIL_FROM"],
    }),
);
const core = await createCore("worker", env);
const mailer = createMailer({
  logger: core.logger,
  isProduction: process.env.NODE_ENV === "production",
  resend:
    env.RESEND_API_KEY && env.EMAIL_FROM
      ? { client: new Resend(env.RESEND_API_KEY), from: env.EMAIL_FROM }
      : undefined,
});
await core.jobs.work(createHandlers(core, mailer), createDeadHandlers(core));
core.logger.info("Worker ready");
