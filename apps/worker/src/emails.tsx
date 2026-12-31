import { createHash } from "node:crypto";
import type { Logger } from "@workspace/core";
import { render } from "react-email";
import type { Resend as ResendClient } from "resend";
import { PASSWORD_EMAIL_SUBJECT, PasswordEmail } from "./password-email";

/** The part of Resend that we use. */
export type Resend = { emails: Pick<ResendClient["emails"], "send"> };

export type Mailer = {
  sendPasswordLink(email: { to: string; link: string }): Promise<void>;
};

/**
 * Sends emails with Resend. Without it, development prints them, so you can open the link. In
 * production that would put the link in the logs, so there every email fails instead.
 */
export function createMailer({
  resend,
  isProduction,
  logger,
  print = console.log,
}: {
  resend?: { client: Resend; from: string };
  isProduction: boolean;
  logger: Logger;
  print?: (text: string) => void;
}): Mailer {
  if (!resend && isProduction) {
    logger.error(
      "No emails can be sent, because RESEND_API_KEY and EMAIL_FROM are missing",
    );
  }

  return {
    async sendPasswordLink({ to, link }) {
      const email = <PasswordEmail link={link} />;
      const text = await render(email, { plainText: true });
      if (!resend) {
        if (isProduction) throw new Error("RESEND_API_KEY is missing");
        print(`\nEmail to ${to}: ${PASSWORD_EMAIL_SUBJECT}\n\n${text}\n`);
        return;
      }
      const { error } = await resend.client.emails.send(
        {
          from: resend.from,
          to,
          subject: PASSWORD_EMAIL_SUBJECT,
          html: await render(email),
          text,
        },
        // A try that got no answer may have worked. With the same key, nobody gets two emails.
        {
          idempotencyKey: createHash("sha256").update(link).digest("hex"),
        },
      );
      // The full message can repeat the address.
      if (error) throw new Error(`Resend refused the email (${error.name})`);
    },
  };
}
