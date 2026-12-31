import "server-only";
import { createCore, sendPasswordEmail } from "@workspace/core";
import { parseEnv } from "@workspace/core/env";
import { betterAuth } from "better-auth";
import { nextCookies } from "better-auth/next-js";
import { after } from "next/server";
import { authOptions } from "./auth-options";
import { webEnv } from "./env";

async function start() {
  const env = parseEnv(webEnv);
  const core = await createCore("web", env);
  const auth = betterAuth({
    ...authOptions({
      db: core.db,
      logger: core.logger,
      secret: env.BETTER_AUTH_SECRET,
      baseURL: env.BETTER_AUTH_URL,
      sendPasswordEmail: (to) => sendPasswordEmail(core, to),
      afterAnswer: (work) => after(work),
    }),
    // Lets server code set cookies. It has to be the last plugin.
    plugins: [nextCookies()],
  });
  return { core, auth };
}

type Server = Awaited<ReturnType<typeof start>>;

// Next.js loads this file more than once: for each kind of route, and again after an edit in
// development. The connections have to survive that.
const shared = globalThis as { fairbackServer?: Promise<Server> };

/**
 * The database, the job queue, the providers and the sign-in. They start with the first request, so
 * the build needs none of them.
 */
export function getServer(): Promise<Server> {
  shared.fairbackServer ??= start().catch((error) => {
    // Otherwise one failed start, such as a database that isn't up yet, would last forever.
    shared.fairbackServer = undefined;
    throw error;
  });
  return shared.fairbackServer;
}
