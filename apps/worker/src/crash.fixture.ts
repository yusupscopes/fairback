// Run by ensure-session.test.ts. Creates a payment, then hangs in the provider call until killed.
import {
  type Core,
  createFakeProvider,
  createJobs,
  createLogger,
  createPayment,
  createProviders,
} from "@workspace/core";
import { createDb } from "@workspace/db";

const databaseUrl = process.env.DATABASE_URL ?? "";
const logger = createLogger("crash", { write: () => {} });
const jobs = createJobs({ databaseUrl, logger });
await jobs.start();

const core: Core = {
  db: createDb(databaseUrl),
  jobs,
  logger,
  providers: createProviders(
    [
      {
        ...createFakeProvider(),
        createCheckout: (input) => {
          console.log(JSON.stringify(input));
          return new Promise(() => {});
        },
      },
    ],
    { USD: "fake" },
  ),
};

await createPayment(core, {
  apiKeyId: "key_test",
  idempotency: { key: "crash", requestHash: "hash" },
  payment: {
    amount: 4500,
    currency: "USD",
    orderId: null,
    customerId: "cust-88",
    description: "Order 1042",
    metadata: {},
    successUrl: "https://shop.example/thanks",
    cancelUrl: "https://shop.example/cart",
  },
});
