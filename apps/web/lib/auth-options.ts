import type { Logger } from "@workspace/core";
import type { Db } from "@workspace/db";
import * as tables from "@workspace/db";
import { PASSWORD_LENGTH } from "@workspace/db/validation";
import type { BetterAuthOptions } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";

export type AuthSettings = {
  db: Db;
  secret: string;
  /** Where the dashboard runs, such as https://fairback.example. */
  baseURL: string;
  logger?: Logger;
  /** Sends the link to set a password. It is called for people who have an account only. */
  sendPasswordEmail: (to: { userId: string; url: string }) => Promise<void>;
  /** Finishes work after the answer was sent. Without it, the answer waits for the work. */
  afterAnswer?: (work: Promise<unknown>) => void;
};

/**
 * The sign-in rules, from SPEC.md section 10. This file never imports Next.js, so scripts and tests
 * use the same rules as the dashboard.
 */
export const authOptions = ({
  db: database,
  secret,
  baseURL,
  logger,
  sendPasswordEmail,
  afterAnswer,
}: AuthSettings) =>
  ({
    appName: "Fairback",
    secret,
    baseURL,
    database: drizzleAdapter(database, { provider: "pg", schema: tables }),
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      requireEmailVerification: true,
      minPasswordLength: PASSWORD_LENGTH.min,
      maxPasswordLength: PASSWORD_LENGTH.max,
      resetPasswordTokenExpiresIn: 60 * 60,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: ({ user, url }) =>
        sendPasswordEmail({ userId: user.id, url }),
    },
    rateLimit: {
      // Better Auth turns it on in production only.
      storage: "database",
      modelName: "authRateLimits",
      customRules: { "/sign-in/email": { window: 60, max: 5 } },
    },
    user: {
      modelName: "users",
      additionalFields: {
        // At most one email a minute, see `sendPasswordEmail` in packages/core.
        passwordEmailSentAt: {
          type: "date",
          required: false,
          input: false,
          returned: false,
        },
      },
    },
    session: { modelName: "sessions" },
    account: { modelName: "accounts" },
    // The token in a reset link is as good as a password for an hour, so only its hash is saved. The
    // job that sends the email needs the whole link, and is deleted minutes after it finishes.
    verification: { modelName: "verifications", storeIdentifier: "hashed" },
    advanced: {
      ...(afterAnswer ? { backgroundTasks: { handler: afterAnswer } } : {}),
    },
    telemetry: { enabled: false },
    ...(logger
      ? {
          logger: {
            level: "warn",
            // Its other values can hold request data, so only errors go along.
            log: (level, message, ...details) =>
              logger[level](
                { err: details.find((detail) => detail instanceof Error) },
                `Better Auth: ${message}`,
              ),
          },
        }
      : {}),
  }) satisfies BetterAuthOptions;
