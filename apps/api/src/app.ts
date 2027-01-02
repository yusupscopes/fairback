import { OpenAPIHono } from "@hono/zod-openapi";
import { Scalar } from "@scalar/hono-api-reference";
import type { Core } from "@workspace/core";
import { pingDb } from "@workspace/db";
import type { ApiEnv } from "./env";
import { errorResponse, handleError } from "./errors";
import { limitBody, requestLog, requireApiKey } from "./middleware";
import { orderRoutes } from "./routes/orders";
import { paymentRoutes } from "./routes/payments";
import { refundRequestRoutes } from "./routes/refund-requests";
import { refundRoutes } from "./routes/refunds";
import { webhookRoutes } from "./routes/webhooks";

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
  app.route("/", webhookRoutes(core));
  app.use("/v1/*", requireApiKey(core), limitBody(100));
  app.route("/", orderRoutes(core));
  app.route("/", paymentRoutes(core));
  app.route("/", refundRoutes(core));
  app.route("/", refundRequestRoutes(core));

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
