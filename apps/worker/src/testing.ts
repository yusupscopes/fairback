import type { Mailer } from "./emails";

/** For tests that aren't about emails. */
export const noEmails: Mailer = {
  sendPasswordLink: () => Promise.reject(new Error("No email was expected")),
};
