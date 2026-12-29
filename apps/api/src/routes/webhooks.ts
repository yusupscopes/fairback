import { type Core, receiveWebhook } from "@workspace/core";
import { Hono } from "hono";
import type { ApiEnv } from "../env";
import { limitBody } from "../middleware";

/** For Stripe only, so it isn't in the API docs. The signature takes the place of an API key. */
export const webhookRoutes = (core: Core) =>
  new Hono<ApiEnv>().post("/webhooks/stripe", limitBody(1024), async (c) => {
    // The signature is for these exact bytes, so nothing may parse them first.
    const rawBody = new Uint8Array(await c.req.arrayBuffer());
    const signature = c.req.header("stripe-signature") ?? "";
    await receiveWebhook(core, "stripe", rawBody, signature);
    return c.json({ received: true });
  });
