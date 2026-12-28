// pnpm apikey:create <name>
import { createDb } from "@workspace/db";
import { createApiKey } from "./api-keys";
import { baseEnv, loadEnv } from "./env";

const name = process.argv.slice(2).join(" ").trim();
if (!name) {
  console.error("Give the key a name: pnpm apikey:create <name>");
  process.exit(1);
}
const db = createDb(loadEnv(baseEnv.pick({ DATABASE_URL: true })).DATABASE_URL);
const { key } = await createApiKey(db, name);
await db.$client.end();
console.log(`API key for "${name}". It is shown only this once:\n\n${key}\n`);
