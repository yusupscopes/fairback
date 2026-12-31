import type { Core } from "@workspace/core";
import { betterAuth } from "better-auth";
import { type AuthSettings, authOptions } from "./auth-options";
import { createUser } from "./create-user";

export const ORIGIN = "http://localhost:3000";
export const EMAIL = "you@example.com";
export const PASSWORD = "correct horse battery";

type Link = { userId: string; url: string };

/** One dashboard server's sign-in, with the real rules. Password emails end up in `links`. */
export function createTestAuth(
  core: Pick<Core, "db" | "logger">,
  {
    limited = false,
    ...settings
  }: Partial<AuthSettings> & { limited?: boolean } = {},
) {
  const links: Link[] = [];
  const options = authOptions({
    db: core.db,
    logger: core.logger,
    secret: "a-secret-that-is-only-for-the-tests",
    baseURL: ORIGIN,
    sendPasswordEmail: async (link) => {
      links.push(link);
    },
    ...settings,
  });
  const auth = betterAuth({
    ...options,
    // Outside production, Better Auth doesn't count tries unless we ask.
    rateLimit: { ...options.rateLimit, enabled: limited },
  });

  /** Sends a request the way a browser does. */
  const send = (path: string, body?: unknown, cookie?: string) =>
    auth.handler(
      new Request(`${ORIGIN}/api/auth${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          origin: ORIGIN,
          "content-type": "application/json",
          "x-forwarded-for": "203.0.113.7",
          ...(cookie ? { cookie } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
  const askForLink = (email = EMAIL) =>
    send("/request-password-reset", { email, redirectTo: "/reset-password" });
  const signIn = (password = PASSWORD, email = EMAIL) =>
    send("/sign-in/email", { email, password });

  return {
    auth,
    links,
    send,
    askForLink,
    signIn,
    /** The token in the last link that was sent. */
    lastToken: () => tokenOf(links.at(-1)?.url ?? ""),
    /** Creates the account of `EMAIL`, and gives it `PASSWORD` the way a person does. */
    async createUser() {
      const user = await createUser(auth, EMAIL);
      await askForLink();
      const token = tokenOf(links.at(-1)?.url ?? "");
      await send("/reset-password", { token, newPassword: PASSWORD });
      return user;
    },
    /** Signs in and returns the session's cookie. */
    async startSession() {
      const answer = await signIn();
      return cookieOf(answer);
    },
    hasSession: async (cookie: string) =>
      (await auth.api.getSession({ headers: new Headers({ cookie }) })) !==
      null,
  };
}

const tokenOf = (url: string) =>
  new URL(url, ORIGIN).pathname.split("/").at(-1) ?? "";

const cookieOf = (answer: Response) =>
  answer.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");
