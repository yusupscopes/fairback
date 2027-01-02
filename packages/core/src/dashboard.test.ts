import {
  agentSteps,
  apiKeys,
  orders,
  payments,
  refundRequests,
  users,
  webhookEvents,
} from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import {
  countDecidedRequests,
  countRefundsInReview,
  countRequestsToApprove,
  findRequestDetails,
  getPaymentHistory,
  getWebhook,
  listDecidedRequestsPage,
  listPaymentsPage,
  listRefundsInReview,
  listRequestsToApprove,
  listWebhooksPage,
} from "./dashboard";
import { approveRefundRequest, rejectRefundRequest } from "./refund-requests";
import { giveUpRefund } from "./refunds";
import {
  createPaidOrder,
  createPaidPayment,
  createTestCore,
  createTestPayment,
  createTestRefund,
  refundWebhook,
  signWebhook,
  type TestCore,
} from "./testing";
import { receiveWebhook } from "./webhooks";

let server: TestCore;
beforeAll(async () => {
  server = await createTestCore("stripe");
});
beforeEach(() =>
  server.core.db.execute(
    sql`TRUNCATE payments, webhook_events, orders, refund_requests, users CASCADE`,
  ),
);
afterAll(() => server.close());

/** Saves payments without the provider. The last one is the newest. */
const savePayments = (count: number, change = {}) =>
  server.core.db.insert(payments).values(
    Array.from({ length: count }, (_, index) => ({
      id: `pay_${String(index + 1).padStart(2, "0")}`,
      provider: "stripe" as const,
      status: "succeeded" as const,
      amount: 100,
      currency: "USD" as const,
      successUrl: "https://shop.example",
      cancelUrl: "https://shop.example",
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, index)),
      ...change,
    })),
  );
const idsOf = ({ rows }: { rows: { id: string | number }[] }) =>
  rows.map(({ id }) => id);

it("goes through the payments with Older and Newer, ten at a time", async () => {
  await savePayments(25);
  const { core } = server;

  const first = await listPaymentsPage(core, {});
  expect(idsOf(first)).toHaveLength(10);
  expect(idsOf(first)[0]).toBe("pay_25");
  expect(first).toMatchObject({ newer: null, older: "pay_16" });

  const second = await listPaymentsPage(core, { olderThan: "pay_16" });
  expect(idsOf(second)[0]).toBe("pay_15");
  expect(second).toMatchObject({ newer: "pay_15", older: "pay_06" });

  const last = await listPaymentsPage(core, { olderThan: "pay_06" });
  expect(idsOf(last)).toEqual([
    "pay_05",
    "pay_04",
    "pay_03",
    "pay_02",
    "pay_01",
  ]);
  expect(last).toMatchObject({ newer: "pay_05", older: null });

  expect(await listPaymentsPage(core, { newerThan: "pay_05" })).toEqual(second);
  expect(await listPaymentsPage(core, { newerThan: "pay_15" })).toEqual(first);
  // Never a first page with only a few rows, and never an empty page for a wrong link.
  expect(await listPaymentsPage(core, { newerThan: "pay_20" })).toEqual(first);
  expect(await listPaymentsPage(core, { olderThan: "nothing" })).toEqual(first);
});

it("finds payments by status, and by the start of a payment or order ID", async () => {
  const { core } = server;
  await core.db.insert(orders).values(
    ["ord_10_1", "ordX10_2"].map((id) => ({
      id,
      customerId: "cust_1",
      currency: "USD" as const,
      items: [],
    })),
  );
  await savePayments(5);
  const change = (id: string, values: Partial<typeof payments.$inferInsert>) =>
    core.db.update(payments).set(values).where(eq(payments.id, id));
  await change("pay_01", { status: "created", orderId: "ord_10_1" });
  await change("pay_02", { status: "pending", orderId: "ordX10_2" });

  const find = async (filter: Parameters<typeof listPaymentsPage>[1]) =>
    idsOf(await listPaymentsPage(core, filter));
  expect(await find({ statuses: ["created", "pending"] })).toEqual([
    "pay_02",
    "pay_01",
  ]);
  expect(await find({ search: "pay_03" })).toEqual(["pay_03"]);
  // "_" and "%" are normal characters here, not wildcards.
  expect(await find({ search: "ord_10" })).toEqual(["pay_01"]);
  expect(await find({ search: "%" })).toEqual([]);
  expect(await find({ search: "pay_", statuses: ["created"] })).toEqual([
    "pay_01",
  ]);
});

it("a payment's history says who did what", async () => {
  const { core } = server;
  await core.db.insert(apiKeys).values({
    id: "key_test",
    name: "Store backend",
    keyHash: "hash",
    lastFour: "4f2a",
  });
  await core.db
    .insert(users)
    .values({ id: "user_1", name: "you", email: "you@example.com" });
  const payment = await createPaidPayment(server);
  const byKey = await createTestRefund(server, { paymentId: payment.id });
  const byPerson = await createTestRefund(
    server,
    { paymentId: payment.id },
    { userId: "user_1" },
  );

  const history = await getPaymentHistory(core, payment.id);

  expect(history.refunds).toMatchObject([
    { id: byPerson.id, by: { user: "you@example.com", apiKey: null } },
    { id: byKey.id, by: { user: null, apiKey: "Store backend" } },
  ]);
  expect(
    history.events.map(({ type, by }) => [type, by.apiKey ?? by.user]),
  ).toEqual([
    ["payment.created", "Store backend"],
    ["payment.pending", null],
    ["payment.succeeded", null],
    ["refund.created", "Store backend"],
    ["refund.created", "you@example.com"],
  ]);
});

it("lists the refunds that need a person, oldest first", async () => {
  const { core, fake } = server;
  await createTestRefund(server);
  const older = await createTestRefund(server);
  const newer = await createTestRefund(server);
  fake.down.add("createRefund");
  for (const { id } of [newer, older]) {
    await core.db.execute(
      sql`UPDATE refunds SET status = 'processing', call_started_at = now() WHERE id = ${id}`,
    );
    await giveUpRefund(core, id);
  }
  fake.down.clear();

  const waiting = await listRefundsInReview(core);

  expect(waiting.map(({ id }) => id)).toEqual([older.id, newer.id]);
  expect(waiting[0]?.providerPaymentId).toMatch(/^pi_/);
  expect(await countRefundsInReview(core)).toBe(2);
});

it("lists webhooks without their payload, and shows one with what it is about", async () => {
  const { core } = server;
  const refund = await createTestRefund(server);
  const payment = await createTestPayment(core);
  const receive = (body: string) =>
    receiveWebhook(core, "stripe", Buffer.from(body), signWebhook(body));
  await receive(refundWebhook(refund.id));
  await receive(refundWebhook(null));
  await receive(
    JSON.stringify({
      id: "evt_checkout",
      object: "event",
      type: "checkout.session.completed",
      data: {
        object: {
          id: payment.providerSessionId,
          client_reference_id: payment.id,
        },
      },
    }),
  );
  await receive(
    JSON.stringify({
      id: "evt_unused",
      object: "event",
      type: "charge.refund.updated",
      data: { object: { id: "re_unused", object: "refund" } },
    }),
  );

  const { rows } = await listWebhooksPage(core, {});
  expect(rows).toHaveLength(4);
  expect(rows[0]).not.toHaveProperty("payload");
  const [unused, checkout, outside, ours] = await Promise.all(
    rows.map(({ id }) => getWebhook(core, id)),
  );
  expect(unused).toMatchObject({ paymentId: null, isRead: false });
  expect(checkout).toMatchObject({ paymentId: payment.id, isRead: true });
  expect(outside).toMatchObject({
    paymentId: null,
    isRead: true,
    status: "ignored",
  });
  expect(ours).toMatchObject({ paymentId: refund.paymentId, isRead: true });
  expect(ours?.payload).toMatchObject({ type: "refund.updated" });

  const ignored = await listWebhooksPage(core, { status: "ignored" });
  expect(idsOf(ignored)).toEqual([unused?.id, outside?.id]);
  await expect(getWebhook(core, 999_999)).rejects.toThrow("No such webhook");
  expect(await core.db.$count(webhookEvents)).toBe(4);
});

/** Saves a request without running the agent. */
const saveRequest = async (
  change: Partial<typeof refundRequests.$inferInsert> = {},
) => {
  const id = `rr_${crypto.randomUUID()}`;
  await server.core.db.insert(refundRequests).values({
    id,
    orderId: `ord_${id}`,
    customerId: "cust_1",
    message: "My mug arrived broken.",
    status: "needs_human",
    ...change,
  });
  return id;
};
const approveMug = {
  decision: "approve" as const,
  claim: "damaged" as const,
  item_skus: ["mug"],
  amount: 2400,
  reason: "Your mug arrived broken.",
};

it("lists the requests that need a person, oldest first, with the price of the order", async () => {
  const { core } = server;
  const { order } = await createPaidOrder(server);
  const newer = await saveRequest({
    orderId: order.id,
    customerId: order.customerId,
    agentProposal: approveMug,
  });
  const older = await saveRequest({ createdAt: new Date("2026-01-01") });
  // The agent hasn't finished these, or someone has decided.
  for (const status of ["queued", "running", "approved", "denied"] as const)
    await saveRequest({ status });

  expect(await countRequestsToApprove(core)).toBe(2);
  expect(await listRequestsToApprove(core)).toMatchObject([
    { id: older, agentProposal: null, orderTotal: null },
    { id: newer, agentProposal: approveMug, orderTotal: 4500 },
  ]);
});

it("doesn't show the price of another customer's order", async () => {
  const { order } = await createPaidOrder(server);
  const id = await saveRequest({ orderId: order.id, customerId: "cust_x" });
  expect(await listRequestsToApprove(server.core)).toMatchObject([
    { orderTotal: null },
  ]);
  expect(await findRequestDetails(server.core, id)).toMatchObject({
    order: null,
    policy: null,
    payments: [],
  });
});

it.each([
  ["what the agent proposed", {}, 2400],
  ["less, if the customer asked for less", { amount: 1000 }, 1000],
  ["never more than the policy allows", { amount: 4500 }, 2400],
  [
    "what the policy allows if the agent said no",
    { decision: "deny", amount: 0 },
    2400,
  ],
  ["nothing if the policy says no", { claim: "changed_mind" }, null],
  ["nothing if the policy asks for a person", { claim: "not_received" }, null],
] as const)("suggests %s", async (_, change, expected) => {
  // Too late for a changed mind, but not for a damaged item.
  const { order } = await createPaidOrder(server, { deliveredDaysAgo: 20 });
  const id = await saveRequest({
    orderId: order.id,
    customerId: order.customerId,
    agentProposal: { ...approveMug, ...change },
  });
  const details = await findRequestDetails(server.core, id);
  expect(details?.suggestedAmount).toBe(expected);
});

it("suggests nothing without an answer from the agent", async () => {
  const { order } = await createPaidOrder(server);
  const id = await saveRequest({
    orderId: order.id,
    customerId: order.customerId,
  });
  const details = await findRequestDetails(server.core, id);
  expect(details?.suggestedAmount).toBeNull();
});

it("goes through the decided requests, newest decision first", async () => {
  const { core } = server;
  await core.db
    .insert(users)
    .values({ id: "user_1", name: "You", email: "you@example.com" });
  for (let n = 0; n < 12; n++)
    await saveRequest({
      status: "denied",
      decidedBy: "agent",
      decidedAt: new Date(Date.UTC(2026, 0, 1, 0, n)),
      // Asked in another order than decided.
      createdAt: new Date(Date.UTC(2025, 0, 1, 0, 60 - n)),
    });
  const { order, payment } = await createPaidOrder(server);
  const mine = await saveRequest({
    orderId: order.id,
    customerId: order.customerId,
  });
  await saveRequest();
  await approveRefundRequest(core, mine, "user_1", {
    paymentId: payment.id,
    amount: 2400,
  });

  expect(await countDecidedRequests(core)).toBe(13);
  const first = await listDecidedRequestsPage(core, {});
  expect(first.rows).toHaveLength(10);
  expect(first.rows[0]).toMatchObject({
    id: mine,
    status: "approved",
    amount: 2400,
    decidedByUser: "you@example.com",
    refundStatus: "pending",
  });
  expect(first.rows[1]).toMatchObject({
    decidedBy: "agent",
    decidedByUser: null,
    refundStatus: null,
  });
  const second = await listDecidedRequestsPage(core, {
    olderThan: first.older ?? "",
  });
  expect(second.rows).toHaveLength(3);
  const times = [...first.rows, ...second.rows].map(
    ({ decidedAt }) => decidedAt?.getTime() ?? 0,
  );
  expect(times).toEqual([...times].sort((a, b) => b - a));
  const back = await listDecidedRequestsPage(core, {
    newerThan: second.newer ?? "",
  });
  expect(idsOf(back)).toEqual(idsOf(first));
});

it("shows one request with its order, policy, payments, steps and refund", async () => {
  const { core } = server;
  const { order, payment } = await createPaidOrder(server);
  const id = await saveRequest({
    orderId: order.id,
    customerId: order.customerId,
    agentProposal: approveMug,
  });
  await core.db.insert(agentSteps).values([
    { refundRequestId: id, attempt: 2, step: 1, kind: "tool" },
    { refundRequestId: id, attempt: 1, step: 2, kind: "error" },
    { refundRequestId: id, attempt: 1, step: 1, kind: "tool" },
  ]);
  const before = await findRequestDetails(core, id);
  expect(before).toMatchObject({
    request: { id, status: "needs_human" },
    order: { id: order.id },
    policy: { outcome: "eligible", maxAmount: 2400 },
    payments: [{ id: payment.id, amount: 4500, amountLeft: 4500 }],
    refund: null,
    decidedByUser: null,
  });
  expect(before?.steps.map(({ attempt, step }) => [attempt, step])).toEqual([
    [1, 1],
    [1, 2],
    [2, 1],
  ]);

  await approveRefundRequest(core, id, "user_gone", {
    paymentId: payment.id,
    amount: 2000,
  });
  expect(await findRequestDetails(core, id)).toMatchObject({
    request: { status: "approved", amount: 2000 },
    refund: { paymentId: payment.id, status: "pending" },
    payments: [{ amountLeft: 2500 }],
  });
  expect(await findRequestDetails(core, "rr_other")).toBeUndefined();
});

it("offers only paid payments, and a rejection makes no refund", async () => {
  const { core } = server;
  const { order } = await createPaidOrder(server);
  await createTestPayment(core, {
    orderId: order.id,
    customerId: order.customerId,
  });
  const id = await saveRequest({
    orderId: order.id,
    customerId: order.customerId,
  });
  const details = await findRequestDetails(core, id);
  expect(details?.payments).toHaveLength(1);
  // Without a proposal there is no claim to check.
  expect(details?.policy).toBeNull();
  await rejectRefundRequest(core, id, "user_1", "Not covered.");
  expect(await findRequestDetails(core, id)).toMatchObject({
    request: { status: "denied", decisionReason: "Not covered." },
    refund: null,
  });
});
