// Only for Better Auth's CLI, which writes its tables. After a change in auth-options.ts, run this
// in apps/web, and then `pnpm db:generate` in the root:
//
//   pnpm dlx auth@1.7 generate --config scripts/auth-cli.ts --output ../../packages/db/src/schema/auth.ts
import { createDb } from "@workspace/db";
import { betterAuth } from "better-auth";
import { authOptions } from "../lib/auth-options";

export const auth = betterAuth(
  authOptions({
    // Nothing connects, and nothing is signed.
    db: createDb("postgres://nobody@localhost/nothing"),
    secret: "only-for-writing-the-tables-not-a-secret",
    baseURL: "http://localhost:3000",
    sendPasswordEmail: async () => {},
  }),
);
