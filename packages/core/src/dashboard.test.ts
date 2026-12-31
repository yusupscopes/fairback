import { apiKeys, orders, payments, users, webhookEvents } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import {
  countRefundsInReview,
  getPaymentHistory,
  getWebhook,
  listPaymentsPage,
  listRefundsInReview,
  listWebhooksPage,
} from "./dashboard";
import { giveUpRefund } from "./refunds";
import {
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
    sql`TRUNCATE payments, webhook_events, orders CASCADE`,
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
