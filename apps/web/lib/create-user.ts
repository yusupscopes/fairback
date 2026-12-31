import type { AuthContext } from "better-auth";

/**
 * Creates an account without a password. Its email counts as verified, because only a person who
 * reads that mailbox can set the password. Fails if the email already has an account.
 */
export async function createUser(
  auth: { $context: Promise<Pick<AuthContext, "internalAdapter">> },
  email: string,
) {
  const { internalAdapter } = await auth.$context;
  return internalAdapter.createUser(
    { email, name: email.split("@")[0] ?? email, emailVerified: true },
    { method: "email-password" },
  );
}
