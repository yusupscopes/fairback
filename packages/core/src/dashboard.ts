import {
  type AgentProposal,
  agentSteps,
  apiKeys,
  orders,
  payments,
  refundRequests,
  refunds,
  timelineEvents,
  users,
  webhookEvents,
} from "@workspace/db";
import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  gt,
  inArray,
  lt,
  or,
  sql,
} from "drizzle-orm";
import type { Core } from "./context";
import { FairbackError } from "./errors";
import { type Payment, readPayments } from "./payments";
import { checkPolicy, type PolicyResult } from "./policy";
import type { ProviderName } from "./providers";
import type { PaymentStatus } from "./status";

/** What the dashboard shows. Everything here only reads. */
type Reader = Pick<Core, "db">;

const PAGE_SIZE = 10;

export type PageLink<Id> = { olderThan?: Id; newerThan?: Id };
/** Newest first. `newer` and `older` are the links to the pages next to this one. */
export type Page<Row extends { id: unknown }> = {
  rows: Row[];
  newer: Row["id"] | null;
  older: Row["id"] | null;
};
type Side<Id> = { of: "older" | "newer"; than: Id } | undefined;

/**
 * Reads one page of a list. `read` starts at the row next to `side`, and goes away from it. A link
 * that leads nowhere, such as one to a row that is gone, gives the first page.
 */
async function readPage<
  Id extends string | number,
  Row extends { id: Id } = { id: Id },
>(
  { olderThan, newerThan }: PageLink<Id>,
  read: (side: Side<Id>, limit: number) => Promise<Row[]>,
): Promise<Page<Row>> {
  const limit = PAGE_SIZE + 1;
  if (newerThan !== undefined) {
    const found = await read({ of: "newer", than: newerThan }, limit);
    // Without one more, this is the first page. Read it from the top, so it is always full.
    if (found.length < limit) return readPage({}, read);
    const rows = found.slice(0, PAGE_SIZE).reverse();
    return { rows, newer: rows[0]?.id ?? null, older: rows.at(-1)?.id ?? null };
  }
  const found = await read(
    olderThan === undefined ? undefined : { of: "older", than: olderThan },
    limit,
  );
  if (olderThan !== undefined && found.length === 0) return readPage({}, read);
  const rows = found.slice(0, PAGE_SIZE);
  return {
    rows,
    newer: olderThan === undefined ? null : (rows[0]?.id ?? null),
    older: found.length > PAGE_SIZE ? (rows.at(-1)?.id ?? null) : null,
  };
}

/** `search` is the start of a payment or order ID, because the lists show IDs shortened. */
export function listPaymentsPage(
  core: Reader,
  {
    statuses,
    search,
    ...link
  }: PageLink<string> & {
    statuses?: PaymentStatus[];
    search?: string;
  },
): Promise<Page<Payment>> {
  return readPage(link, (side, limit) =>
    readPayments(
      core,
      and(
        statuses && inArray(payments.status, statuses),
        search
          ? or(
              sql`starts_with(${payments.id}, ${search})`,
              sql`starts_with(${payments.orderId}, ${search})`,
            )
          : undefined,
        side &&
          sql`(${payments.createdAt}, ${payments.id})
              ${side.of === "older" ? sql`<` : sql`>`}
              (SELECT p.created_at, p.id FROM payments p WHERE p.id = ${side.than})`,
      ),
      limit,
      side?.of === "newer" ? "oldest first" : "newest first",
    ),
  );
}

export async function countWaitingPayments({ db }: Reader): Promise<number> {
  return db.$count(payments, inArray(payments.status, ["created", "pending"]));
}

/** Who did something. Both are null for the agent, a job or a webhook. */
const by = { apiKey: apiKeys.name, user: users.email };

/** The refunds of a payment, newest first, and everything that happened to it, oldest first. */
export async function getPaymentHistory({ db }: Reader, paymentId: string) {
  const [refundRows, eventRows] = await Promise.all([
    db
      .select({ refund: refunds, by })
      .from(refunds)
      .leftJoin(apiKeys, eq(apiKeys.id, refunds.createdBy))
      .leftJoin(users, eq(users.id, refunds.createdBy))
      .where(eq(refunds.paymentId, paymentId))
      .orderBy(desc(refunds.createdAt), desc(refunds.id)),
    db
      .select({ event: timelineEvents, amount: refunds.amount, by })
      .from(timelineEvents)
      .leftJoin(refunds, eq(refunds.id, timelineEvents.refundId))
      .leftJoin(
        apiKeys,
        eq(apiKeys.id, sql`${timelineEvents.data}->>'api_key_id'`),
      )
      .leftJoin(users, eq(users.id, timelineEvents.actor))
      .where(eq(timelineEvents.paymentId, paymentId))
      .orderBy(asc(timelineEvents.id)),
  ]);
  return {
    refunds: refundRows.map((row) => ({ ...row.refund, by: row.by })),
    events: eventRows.map((row) => ({
      ...row.event,
      refundAmount: row.amount,
      by: row.by,
    })),
  };
}
type PaymentHistory = Awaited<ReturnType<typeof getPaymentHistory>>;
export type TimelineEvent = PaymentHistory["events"][number];
export type PaymentRefund = PaymentHistory["refunds"][number];

const isInReview = eq(refunds.status, "needs_review");

export const countRefundsInReview = ({ db }: Reader): Promise<number> =>
  db.$count(refunds, isInReview);

/** Refunds that wait for a person, oldest first. */
export async function listRefundsInReview({ db }: Reader) {
  const rows = await db
    .select({
      refund: refunds,
      providerPaymentId: payments.providerPaymentId,
      orderId: payments.orderId,
      customerId: payments.customerId,
    })
    .from(refunds)
    .innerJoin(payments, eq(payments.id, refunds.paymentId))
    .where(isInReview)
    .orderBy(asc(refunds.createdAt), asc(refunds.id))
    .limit(100);
  return rows.map(({ refund, ...payment }) => ({ ...refund, ...payment }));
}
export type RefundInReview = Awaited<
  ReturnType<typeof listRefundsInReview>
>[number];

const needsPerson = eq(refundRequests.status, "needs_human");
const isDecided = inArray(refundRequests.status, ["approved", "denied"]);
/** Another customer's order stays hidden, for people as well as for the agent. */
const isOwnOrder = and(
  eq(orders.id, refundRequests.orderId),
  eq(orders.customerId, refundRequests.customerId),
);
type OrderPrice = Pick<typeof orders.$inferSelect, "items" | "shippingFee">;
export const totalOf = ({ items, shippingFee }: OrderPrice) =>
  items.reduce((sum, item) => sum + item.amount, shippingFee);

export const countRequestsToApprove = ({ db }: Reader): Promise<number> =>
  db.$count(refundRequests, needsPerson);

/** Refund requests that wait for a person, oldest first. */
export async function listRequestsToApprove({ db }: Reader) {
  const rows = await db
    .select({ request: refundRequests, order: orders })
    .from(refundRequests)
    .leftJoin(orders, isOwnOrder)
    .where(needsPerson)
    .orderBy(asc(refundRequests.createdAt), asc(refundRequests.id))
    .limit(100);
  return rows.map(({ request, order }) => ({
    ...request,
    orderTotal: order && totalOf(order),
  }));
}
export type RequestToApprove = Awaited<
  ReturnType<typeof listRequestsToApprove>
>[number];

export const countDecidedRequests = ({ db }: Reader): Promise<number> =>
  db.$count(refundRequests, isDecided);

const whoDecided = eq(users.id, refundRequests.decidedBy);

export function listDecidedRequestsPage(
  { db }: Reader,
  link: PageLink<string>,
) {
  return readPage(link, (side, limit) => {
    const inOrder = side?.of === "newer" ? asc : desc;
    return db
      .select({
        ...getTableColumns(refundRequests),
        decidedByUser: users.email,
        refundStatus: refunds.status,
      })
      .from(refundRequests)
      .leftJoin(users, whoDecided)
      .leftJoin(refunds, eq(refunds.refundRequestId, refundRequests.id))
      .where(
        and(
          isDecided,
          side &&
            sql`(${refundRequests.decidedAt}, ${refundRequests.id})
                ${side.of === "older" ? sql`<` : sql`>`}
                (SELECT r.decided_at, r.id FROM refund_requests r WHERE r.id = ${side.than})`,
        ),
      )
      .orderBy(inOrder(refundRequests.decidedAt), inOrder(refundRequests.id))
      .limit(limit);
  });
}
export type DecidedRequest = Awaited<
  ReturnType<typeof listDecidedRequestsPage>
>["rows"][number];

/** Everything about one request. Nothing if there is no such request. */
export async function findRequestDetails({ db }: Reader, id: string) {
  const [found] = await db
    .select({
      request: refundRequests,
      order: orders,
      decidedByUser: users.email,
      refund: refunds,
    })
    .from(refundRequests)
    .leftJoin(orders, isOwnOrder)
    .leftJoin(users, whoDecided)
    .leftJoin(refunds, eq(refunds.refundRequestId, refundRequests.id))
    .where(eq(refundRequests.id, id));
  if (!found) return undefined;
  const { request, order } = found;
  const [steps, paid] = await Promise.all([
    db
      .select()
      .from(agentSteps)
      .where(eq(agentSteps.refundRequestId, id))
      .orderBy(asc(agentSteps.attempt), asc(agentSteps.step)),
    order
      ? db
          .select()
          .from(payments)
          .where(
            and(
              eq(payments.orderId, order.id),
              eq(payments.status, "succeeded"),
            ),
          )
          .orderBy(asc(payments.createdAt), asc(payments.id))
      : [],
  ]);
  const proposal = request.agentProposal;
  // The policy's answer to what the agent understood.
  const policy =
    order && proposal
      ? checkPolicy(
          order,
          { claim: proposal.claim, itemSkus: proposal.item_skus },
          request.createdAt,
        )
      : null;
  return {
    ...found,
    steps,
    /** What the refund can come from. */
    payments: paid.map((payment) => ({
      id: payment.id,
      amount: payment.amount,
      amountLeft: payment.amount - payment.amountRefundReserved,
    })),
    policy,
    suggestedAmount: suggestAmount(proposal, policy),
  };
}

/**
 * What a person could approve, in cents. Never more than the policy allows, because the message may
 * have fooled the agent. Null if the policy has no amount: then the person has to think of one.
 */
function suggestAmount(
  proposal: AgentProposal | null,
  policy: PolicyResult | null,
): number | null {
  if (policy?.outcome !== "eligible") return null;
  return proposal?.decision === "approve" && proposal.amount > 0
    ? Math.min(proposal.amount, policy.maxAmount)
    : policy.maxAmount;
}
export type RequestDetails = NonNullable<
  Awaited<ReturnType<typeof findRequestDetails>>
>;

export type WebhookStatus = (typeof webhookEvents.$inferSelect)["status"];

export function listWebhooksPage(
  { db }: Reader,
  { status, ...link }: PageLink<number> & { status?: WebhookStatus },
) {
  // A payload can be large, and the list doesn't show it.
  const { payload, ...columns } = getTableColumns(webhookEvents);
  return readPage(link, (side, limit) =>
    db
      .select(columns)
      .from(webhookEvents)
      .where(
        and(
          status && eq(webhookEvents.status, status),
          side?.of === "older" ? lt(webhookEvents.id, side.than) : undefined,
          side?.of === "newer" ? gt(webhookEvents.id, side.than) : undefined,
        ),
      )
      .orderBy(
        side?.of === "newer" ? asc(webhookEvents.id) : desc(webhookEvents.id),
      )
      .limit(limit),
  );
}

export const countFailedWebhooks = ({ db }: Reader): Promise<number> =>
  db.$count(webhookEvents, eq(webhookEvents.status, "failed"));

/**
 * One webhook with its payload, and the payment it is about if that is ours.
 * `isRead` is false for an event type that Fairback doesn't use, so nothing links it to a payment.
 */
export async function getWebhook(
  { db, providers }: Pick<Core, "db" | "providers">,
  id: number,
) {
  const [event] = await db
    .select()
    .from(webhookEvents)
    .where(eq(webhookEvents.id, id));
  if (!event) throw new FairbackError("not_found", "No such webhook.");
  const { checkout, refund } = providers
    .get(event.provider as ProviderName)
    .readWebhook(event.payload);
  const [found] = checkout
    ? await db
        .select({ paymentId: payments.id })
        .from(payments)
        .where(eq(payments.id, checkout.paymentId))
    : refund?.refundId
      ? await db
          .select({ paymentId: refunds.paymentId })
          .from(refunds)
          .where(eq(refunds.id, refund.refundId))
      : [];
  return {
    ...event,
    paymentId: found?.paymentId ?? null,
    isRead: Boolean(checkout || refund),
  };
}
