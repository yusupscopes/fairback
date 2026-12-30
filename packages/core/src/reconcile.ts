import { payments, refunds } from "@workspace/db";
import { and, inArray, lt, sql } from "drizzle-orm";
import type { Core } from "./context";
import { ensureSession, failWithoutCheckout, syncPayment } from "./payments";
import { ProviderSetupError, ProviderUnclearError } from "./providers";
import { executeRefund } from "./refunds";

const MAX_PAYMENTS = 100;
/** Half as many, because a refund can need two calls. */
const MAX_REFUNDS = 50;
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

const findOpenRefunds = ({ db }: Core) =>
  db
    .select({ id: refunds.id })
    .from(refunds)
    .where(
      and(
        inArray(refunds.status, ["pending", "processing"]),
        lt(refunds.createdAt, sql`now() - interval '15 minutes'`),
        // Its job is busy with it.
        lt(refunds.updatedAt, sql`now() - interval '1 minute'`),
      ),
    )
    .orderBy(sql`random()`)
    .limit(MAX_REFUNDS);

/**
 * Asks the provider about payments and refunds that are open for too long, in case a webhook or job
 * was lost.
 */
export async function reconcile(core: Core): Promise<void> {
  await Promise.all([
    findOpenPayments(core).then((open) =>
      checkAll(core, open, reconcilePayment, ({ payment }) => ({
        payment_id: payment.id,
      })),
    ),
    findOpenRefunds(core).then((open) =>
      checkAll(
        core,
        open,
        (core, { id }) => executeRefund(core, id, { actor: "reconcile" }),
        ({ id }) => ({ refund_id: id }),
      ),
    ),
  ]);
}

async function reconcilePayment(core: Core, { payment, giveUp }: OpenPayment) {
  if (payment.status === "pending") {
    await syncPayment(core, payment, "reconcile");
  } else if (giveUp) {
    await failWithoutCheckout(core, payment.id);
  } else {
    await ensureSession(core, payment.id, "reconcile");
  }
}

async function checkAll<Item>(
  core: Core,
  open: Item[],
  check: (core: Core, item: Item) => Promise<void>,
  idOf: (item: Item) => object,
) {
  const checkNext = async () => {
    for (let next = open.pop(); next; next = open.pop()) {
      await checkOne(core, next, check, idOf);
    }
  };
  await Promise.all(Array.from({ length: CALLS_AT_ONCE }, checkNext));
}

async function checkOne<Item>(
  core: Core,
  item: Item,
  check: (core: Core, item: Item) => Promise<void>,
  idOf: (item: Item) => object,
) {
  try {
    await check(core, item);
  } catch (err) {
    // One failure never stops the others. The next run tries it again.
    const isTemporary =
      err instanceof ProviderUnclearError &&
      !(err instanceof ProviderSetupError);
    core.logger[isTemporary ? "warn" : "error"](
      { ...idOf(item), err },
      "Couldn't reconcile",
    );
  }
}
