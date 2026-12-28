import type { Logger } from "@workspace/core";

/** What the middleware adds to each request. */
export type ApiEnv = {
  Variables: { requestId: string; logger: Logger; apiKeyId: string };
};
