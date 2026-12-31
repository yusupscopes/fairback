import { createLogger } from "@workspace/core";
import { expect, it, vi } from "vitest";
import { createMailer, type Resend } from "./emails";

const link =
  "https://fairback.example/api/auth/reset-password/token?callbackURL=%2Freset-password";
const email = { to: "you@example.com", link };

function setUp(options: Partial<Parameters<typeof createMailer>[0]> = {}) {
  const logs: string[] = [];
  const printed: string[] = [];
  const send = vi.fn<Resend["emails"]["send"]>(async () => ({
    data: { id: "email_1" },
    error: null,
    headers: null,
  }));
  const mailer = createMailer({
    logger: createLogger("test", { write: (line) => logs.push(line) }),
    print: (text) => printed.push(text),
    isProduction: false,
    ...options,
  });
  return { mailer, send, logs, printed };
}

it("development without a key prints the email with a link that opens", async () => {
  const { mailer, printed, logs } = setUp();
  await mailer.sendPasswordLink(email);
  expect(printed).toHaveLength(1);
  expect(printed[0]).toContain("you@example.com");
  expect(printed[0]).toContain(link);
  expect(logs.join()).not.toContain("reset-password");
});

it("production without a key fails, and never prints or logs the link", async () => {
  const { mailer, printed, logs } = setUp({ isProduction: true });
  await expect(mailer.sendPasswordLink(email)).rejects.toThrow(
    "RESEND_API_KEY",
  );
  expect(printed).toEqual([]);
  expect(logs.join()).toContain("RESEND_API_KEY");
  expect(logs.join()).not.toContain("reset-password");
});

it("sends the link in HTML and in text, and a repeated try is the same email", async () => {
  const { send, printed } = setUp();
  const { mailer } = setUp({
    isProduction: true,
    resend: { client: { emails: { send } }, from: "Fairback <hi@example.com>" },
  });
  await mailer.sendPasswordLink(email);
  await mailer.sendPasswordLink(email);
  await mailer.sendPasswordLink({ ...email, link: `${link}&other` });

  const [message, options] = send.mock.calls[0] ?? [];
  expect(message).toMatchObject({
    to: "you@example.com",
    from: "Fairback <hi@example.com>",
    subject: "Set your Fairback password",
    text: expect.stringContaining(link),
    html: expect.stringContaining(`href="${link}"`),
  });
  const keys = send.mock.calls.map(([, sent]) => sent?.idempotencyKey);
  expect(keys[1]).toBe(keys[0]);
  expect(keys[2]).not.toBe(keys[0]);
  // The key ends up in Resend's logs.
  expect(options?.idempotencyKey).not.toContain("token");
  expect(printed).toEqual([]);
});

it("a refused email is an error without the address or the link", async () => {
  const { mailer } = setUp({
    resend: {
      client: {
        emails: {
          send: async () => ({
            data: null,
            error: {
              name: "validation_error",
              message: `Can't send ${link} to you@example.com`,
              statusCode: 422,
            },
            headers: null,
          }),
        },
      },
      from: "hi@example.com",
    },
  });
  await expect(mailer.sendPasswordLink(email)).rejects.toThrow(
    /^Resend refused the email \(validation_error\)$/,
  );
});
