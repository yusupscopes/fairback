import { runMigrations } from "./migrate";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("Missing env variable: DATABASE_URL");
  process.exit(1);
}
await runMigrations(url);
console.log("Migrations are up to date.");
