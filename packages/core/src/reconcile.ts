import { payments } from "@workspace/db";
import { and, inArray, lt, sql } from "drizzle-orm";
import type { Core } from "./context";
import { ensureSession, failWithoutCheckout, syncPayment } from "./payments";
import { ProviderSetupError, ProviderUnclearError } from "./providers";

const MAX_PAYMENTS = 100;
const CALLS_AT_ONCE = 5;

type OpenPayment = Awaited<ReturnType<typeof findOpenPayments>>[number];

const findOpenPayments = ({ db }: Core) =>
  db
    .select({
      payment: payments,
      giveUp: sql<boolean>`${payments.createdAt} < now() - interval '25 minutes'`,
    })
    .from(payments)
    .where(
      and(
        inArray(payments.status, ["created", "pending"]),
        lt(payments.createdAt, sql`now() - interval '15 minutes'`),
      ),
    )
    // In a fixed order, 100 payments that can't be checked would block all others for ever.
    .orderBy(sql`random()`)
    .limit(MAX_PAYMENTS);

/** Asks the provider about payments that are open for too long, in case a webhook or job was lost. */
export async function reconcile(core: Core): Promise<void> {
  const open = await findOpenPayments(core);
  const checkNext = async () => {
    for (let next = open.pop(); next; next = open.pop()) {
      await reconcilePayment(core, next);
    }
  };
  await Promise.all(Array.from({ length: CALLS_AT_ONCE }, checkNext));
}

async function reconcilePayment(core: Core, { payment, giveUp }: OpenPayment) {
  try {
    if (payment.status === "pending") {
      await syncPayment(core, payment, "reconcile");
    } else if (giveUp) {
      await failWithoutCheckout(core, payment.id);
    } else {
      await ensureSession(core, payment.id, "reconcile");
    }
  } catch (err) {
    // One payment never stops the others. The next run tries it again.
    const isTemporary =
      err instanceof ProviderUnclearError &&
      !(err instanceof ProviderSetupError);
    core.logger[isTemporary ? "warn" : "error"](
      { payment_id: payment.id, err },
      "Couldn't reconcile a payment",
    );
  }
}
