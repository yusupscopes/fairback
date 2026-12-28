import { OpenAPIHono } from "@hono/zod-openapi";
import { Scalar } from "@scalar/hono-api-reference";
import { type Core, FairbackError } from "@workspace/core";
import { pingDb } from "@workspace/db";
import { bodyLimit } from "hono/body-limit";
import type { ApiEnv } from "./env";
import { errorResponse, handleError } from "./errors";
import { requestLog, requireApiKey } from "./middleware";
import { orderRoutes } from "./routes/orders";
import { paymentRoutes } from "./routes/payments";

const MAX_BODY_BYTES = 100 * 1024;

/** Builds the API without opening a port, so tests can call it directly. */
export function createApp(core: Core) {
  const app = new OpenAPIHono<ApiEnv>();
  app.onError(handleError);
  app.notFound((c) => errorResponse(c, "not_found", "There is no such page."));

  // Before the request log, because monitors call these all day.
  app.get("/healthz", (c) => c.json({ status: "ok" }));
  app.get("/readyz", async (c) => {
    try {
      await pingDb(core.db);
      return c.json({ status: "ok" });
    } catch {
      return c.json({ status: "database unreachable" }, 503);
    }
  });

  app.use(requestLog(core));
  app.use(
    "/v1/*",
    requireApiKey(core),
    bodyLimit({
      maxSize: MAX_BODY_BYTES,
      onError: () => {
        throw new FairbackError("invalid_request", "The body is over 100 KB.");
      },
    }),
  );
  app.route("/", orderRoutes(core));
  app.route("/", paymentRoutes(core));

  app.openAPIRegistry.registerComponent("securitySchemes", "apiKey", {
    type: "http",
    scheme: "bearer",
    description: "Make a key with `pnpm apikey:create <name>`.",
  });
  app.doc31("/openapi.json", {
    openapi: "3.1.0",
    info: {
      title: "Fairback API",
      version: "1",
      description:
        "Take payments and pay refunds. Stripe test mode only. Amounts are whole cents in USD.",
    },
  });
  app.get("/docs", Scalar({ url: "/openapi.json", pageTitle: "Fairback API" }));

  return app;
}
