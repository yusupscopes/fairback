// Starts all that the browser test needs: an empty Postgres, one refund request, the dashboard as
// it was built, and the worker. Nothing here reads .env, so it can't reach a real account.
import { spawn } from "node:child_process";
import { join } from "node:path";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { createLogger } from "@workspace/core";
import { createDb, orders, payments, refundRequests } from "@workspace/db";
import { runMigrations } from "../../../packages/db/src/migrate";
import { createTestAuth } from "../lib/testing";
import { REQUEST_ID, WEB_PORT, WEB_URL } from "./values";

const web = join(import.meta.dirname, "..");
const worker = join(web, "../worker");

const container = await new PostgreSqlContainer("postgres:17-alpine").start();
const databaseUrl = container.getConnectionUri();
await runMigrations(databaseUrl);

const db = createDb(databaseUrl);
await createTestAuth({ db, logger: createLogger("e2e") }).createUser();
await addRequest();
await db.$client.end();

const env = {
  PATH: process.env.PATH,
  NODE_ENV: "production",
  DATABASE_URL: databaseUrl,
  ENABLE_FAKE_PROVIDER: "true",
  STRIPE_SECRET_KEY: "sk_test_not_used",
  BETTER_AUTH_SECRET: "a-secret-that-is-only-for-the-tests",
  BETTER_AUTH_URL: WEB_URL,
  NEXT_PUBLIC_APP_URL: WEB_URL,
  OPENAI_API_KEY: "not-used",
  AI_MODEL: "not-used",
} as const;
const run = (cwd: string, command: string, args: string[]) =>
  spawn(command, args, { cwd, env, stdio: "inherit" }).on("exit", stop);
const apps = [
  run(web, "node_modules/.bin/next", ["start", "--port", String(WEB_PORT)]),
  run(worker, "node", ["--import", "tsx", "src/index.ts"]),
];

process.on("SIGTERM", stop).on("SIGINT", stop);

async function stop() {
  for (const app of apps) app.off("exit", stop).kill();
  await container.stop();
  process.exit();
}

/** A request for more than the automatic limit, which the agent left to a person. */
async function addRequest() {
  const order = { id: "ord_10288", customerId: "cust_10288" };
  const now = Date.now();
  await db.insert(orders).values({
    ...order,
    currency: "USD",
    items: [
      { sku: "blender", name: "Blender", amount: 31250, final_sale: false },
    ],
    deliveredAt: new Date(now - 12 * 24 * 60 * 60 * 1000),
  });
  await db.insert(payments).values({
    id: `pay_${"e2e0".repeat(8)}`,
    provider: "fake",
    status: "succeeded",
    amount: 31250,
    currency: "USD",
    orderId: order.id,
    customerId: order.customerId,
    successUrl: "https://shop.example/thanks",
    cancelUrl: "https://shop.example/cart",
    // The form that the fake provider knows from the seed data.
    providerPaymentId: "pi_fake_seed_31250_e2e",
    succeededAt: new Date(now),
  });
  await db.insert(refundRequests).values({
    id: REQUEST_ID,
    orderId: order.id,
    customerId: order.customerId,
    message:
      "The blender arrived with a cracked jug. I would like my money back.",
    status: "needs_human",
    agentProposal: {
      decision: "approve",
      claim: "damaged",
      item_skus: ["blender"],
      amount: 31250,
      reason: "Your blender arrived with a cracked jug, so we refund it.",
    },
    guardReasons: ["Above the $50.00 automatic limit"],
  });
}
