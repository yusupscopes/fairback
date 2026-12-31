// pnpm user:create <email>
import { createCore, sendPasswordEmail } from "@workspace/core";
import { loadEnv } from "@workspace/core/env";
import { users } from "@workspace/db";
import { emailForm } from "@workspace/db/validation";
import { betterAuth } from "better-auth";
import { eq } from "drizzle-orm";
import { authOptions } from "../lib/auth-options";
import { createUser } from "../lib/create-user";
import { webEnv } from "../lib/env";

const input = emailForm.safeParse({ email: process.argv[2]?.toLowerCase() });
if (!input.success) {
  console.error("Give an email address: pnpm user:create <email>");
  process.exit(1);
}
const { email } = input.data;
const env = loadEnv(webEnv);
const core = await createCore("web", env);
const auth = betterAuth(
  authOptions({
    db: core.db,
    logger: core.logger,
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    sendPasswordEmail: (to) => sendPasswordEmail(core, to),
  }),
);

if (await core.db.$count(users, eq(users.email, email))) {
  console.error(
    `${email} already has an account. They can use "Forgot password?" on the sign-in page.`,
  );
  process.exitCode = 1;
} else {
  await createUser(auth, email);
  await auth.api.requestPasswordReset({
    body: { email, redirectTo: "/reset-password" },
  });
  console.log(
    `Created an account for ${email}. The worker emails a link to set a password. It works for 1 hour.`,
  );
}
await core.jobs.stop();
await core.db.$client.end();
