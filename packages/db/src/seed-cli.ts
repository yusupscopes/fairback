import { createDb } from "./client";
import { seed } from "./seed";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("Missing env variable: DATABASE_URL");
  process.exit(1);
}
if (process.env.ENABLE_FAKE_PROVIDER !== "true") {
  console.error(
    "Seed data uses the fake provider. Set ENABLE_FAKE_PROVIDER=true first, so its payments can be refunded.",
  );
  process.exit(1);
}
const db = createDb(url);
await seed(db);
await db.$client.end();
console.log("The database has the 200 seed orders, ord_10001 to ord_10200.");
