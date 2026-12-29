import {
  type Core,
  checkApiKey,
  countRequest,
  FairbackError,
  newId,
} from "@workspace/core";
import { bodyLimit } from "hono/body-limit";
import { createMiddleware } from "hono/factory";
import type { ApiEnv } from "./env";

/** Gives each request an ID, and logs one line when it ends. The query isn't logged. */
export const requestLog = (core: Core) =>
  createMiddleware<ApiEnv>(async (c, next) => {
    const requestId = newId("req");
    const logger = core.logger.child({ request_id: requestId });
    c.set("requestId", requestId);
    c.set("logger", logger);
    c.header("X-Request-Id", requestId);
    const start = performance.now();
    await next();
    logger.info(
      {
        method: c.req.method,
        path: c.req.path,
        status: c.res.status,
        ms: Math.round(performance.now() - start),
      },
      "Request",
    );
  });

export const limitBody = (kilobytes: number) =>
  bodyLimit({
    maxSize: kilobytes * 1024,
    onError: () => {
      throw new FairbackError(
        "invalid_request",
        `The body is over ${kilobytes} KB.`,
      );
    },
  });

/** Lets only valid API keys through, up to 100 requests a minute each. */
export const requireApiKey = ({ db }: Core) =>
  createMiddleware<ApiEnv>(async (c, next) => {
    const key = /^Bearer (\S+)$/i.exec(
      c.req.header("authorization") ?? "",
    )?.[1];
    const apiKeyId = key && (await checkApiKey(db, key));
    if (!apiKeyId) {
      throw new FairbackError(
        "unauthorized",
        "Send a valid API key as: Authorization: Bearer fb_test_…",
      );
    }
    const waitSeconds = await countRequest(db, apiKeyId);
    if (waitSeconds > 0) {
      c.header("Retry-After", String(waitSeconds));
      throw new FairbackError(
        "rate_limited",
        `Too many requests. Try again in ${waitSeconds} seconds.`,
      );
    }
    c.set("apiKeyId", apiKeyId);
    await next();
  });
