import { serve } from "@hono/node-server";
import { createLogger } from "@workspace/core";
import { baseEnv, loadEnv } from "@workspace/core/env";
import { createDb } from "@workspace/db";
import { z } from "zod";
import { createApp } from "./app";

const env = loadEnv(
  baseEnv.extend({
    API_PORT: z.coerce
      .number("must be a port number")
      .int()
      .min(1)
      .max(65535)
      .default(4000),
  }),
);
const logger = createLogger("api");
const app = createApp({ db: createDb(env.DATABASE_URL) });

serve({ fetch: app.fetch, port: env.API_PORT }, ({ port }) =>
  logger.info({ port }, "API ready"),
);
