import type { RefundAgent } from "@workspace/core";
import type { Mailer } from "./emails";

/** For tests that aren't about emails. */
export const noEmails: Mailer = {
  sendPasswordLink: () => Promise.reject(new Error("No email was expected")),
};

/** For tests that aren't about refund requests. */
export const noAgent: RefundAgent = () =>
  Promise.reject(new Error("No refund request was expected"));
