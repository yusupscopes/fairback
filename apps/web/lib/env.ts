import { baseEnv } from "@workspace/core/env";
import { z } from "zod";

const address = z.url({ protocol: /^https?$/, error: "must be a web address" });

export const webEnv = baseEnv.extend({
  BETTER_AUTH_SECRET: z.string().min(32, "must have at least 32 characters"),
  BETTER_AUTH_URL: address,
  NEXT_PUBLIC_APP_URL: address,
});
