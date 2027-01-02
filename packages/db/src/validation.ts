/**
 * What people and other systems may send us. The rules start from the tables. Always `.pick()` the
 * fields and add `.strict()`, so nobody can send a status or a reserved amount.
 *
 * The browser uses this file too, so it never imports the database connection.
 */
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";
import { apiKeys, refundRequests, refunds, users } from "./schema";

/** Better Auth uses the same limits, see apps/web/lib/auth-options.ts. */
export const PASSWORD_LENGTH = { min: 8, max: 128 };

/** Postgres can't save a zero byte or half of an emoji. */
export const canBeSaved = (text: string) =>
  !text.includes("\u0000") && text.isWellFormed();
const text = (max: number, missing: string) =>
  z
    .string()
    .trim()
    .min(1, missing)
    .max(max, `Use at most ${max} characters.`)
    .refine(canBeSaved, "This has characters that can't be saved.");

/** "$1,250.00", "24.00" or "24". Not "24.5" or "24,50", because those could be a slip. */
const DOLLARS = /^\$?(\d{1,3}(?:,\d{3})+|\d{1,9})(?:\.(\d{2}))?$/;

/** People type dollars, and we save whole cents. It never uses a decimal number on the way. */
export const dollarsToCents = z
  .string()
  .trim()
  .transform((typed, ctx) => {
    const [, dollars, cents = "00"] = DOLLARS.exec(typed) ?? [];
    const amount = Number(`${dollars?.replaceAll(",", "")}${cents}`);
    if (dollars !== undefined && amount > 0) return amount;
    ctx.addIssue({
      code: "custom",
      message: "Enter an amount in dollars, such as $24.00.",
    });
    return z.NEVER;
  });

const user = createInsertSchema(users, {
  email: () => z.email("Enter an email address, such as you@example.com."),
});
export const emailForm = user.pick({ email: true }).strict();
export const signInForm = emailForm
  .extend({ password: z.string().min(1, "Enter your password.") })
  .strict();
export const newPasswordForm = z.strictObject({
  newPassword: z
    .string()
    .min(PASSWORD_LENGTH.min, `Use at least ${PASSWORD_LENGTH.min} characters.`)
    .max(PASSWORD_LENGTH.max, `Use at most ${PASSWORD_LENGTH.max} characters.`),
});

const refund = createInsertSchema(refunds, {
  paymentId: () => text(255, "The payment is missing."),
  amount: () => dollarsToCents,
  reason: () => text(500, "Write why you refund this payment."),
});
export const refundForm = refund
  .pick({ paymentId: true, amount: true, reason: true })
  .extend({
    /** One for each time the dialog opens, so a double click makes one refund. */
    requestId: z.uuid(),
  })
  .strict();
export const refundId = refund.pick({ id: true }).strict();
/** Retry and Mark as failed. The tick says that the person looked in Stripe. */
export const refundDecision = refundId
  .extend({ checkedStripe: z.literal(true) })
  .strict();

const refundRequest = createInsertSchema(refundRequests, {
  id: () => z.string().min(1).max(255),
  // Not a function, so the note can't be null or left out, although the column can.
  decisionReason: text(500, "Write why you reject this request."),
});
/** Approve. The person can lower the amount, and picks the payment if there are several. */
export const approveRequestForm = refund
  .pick({ paymentId: true, amount: true })
  .extend({ id: refundRequest.shape.id })
  .strict();
export const rejectRequestForm = refundRequest
  .pick({ id: true, decisionReason: true })
  .strict();

export const newApiKeyForm = createInsertSchema(apiKeys, {
  name: () => text(100, "Give the key a name."),
})
  .pick({ name: true })
  .strict();
export const apiKeyId = createInsertSchema(apiKeys).pick({ id: true }).strict();

export const webhookId = z.strictObject({ id: z.int().positive() });
