import { serve } from "@hono/node-server";
import { createCore } from "@workspace/core";
import { baseEnv, loadEnv } from "@workspace/core/env";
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
    STRIPE_WEBHOOK_SECRET: z
      .string()
      .startsWith("whsec_", "is not a whsec_ secret"),
  }),
);
const core = await createCore("api", env);

serve({ fetch: createApp(core).fetch, port: env.API_PORT }, ({ port }) =>
  core.logger.info({ port }, "API ready"),
);
