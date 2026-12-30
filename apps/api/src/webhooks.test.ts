import {
  checkoutWebhook,
  createTestPayment,
  createTestRefund,
  refundWebhook,
  signWebhook,
} from "@workspace/core/testing";
import { webhookEvents } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { createTestApi, readJson, type TestApi } from "./testing";

let api: TestApi;
beforeAll(async () => {
  api = await createTestApi("stripe");
});
afterAll(() => api.close());
beforeEach(async () => {
  await api.core.db.delete(webhookEvents);
  await api.core.db.execute(
    sql`DELETE FROM pgboss.job WHERE name = 'webhook.process'`,
  );
});

/** Sends a webhook without an API key, as Stripe does. */
const deliver = (body: string, signature: string | null = signWebhook(body)) =>
  api.app.request("/webhooks/stripe", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(signature === null ? {} : { "stripe-signature": signature }),
    },
    body,
  });
const saved = () => api.core.db.select().from(webhookEvents);
const queued = async () => {
  const { rows } = await api.core.db.execute(
    sql`SELECT data, retry_limit FROM pgboss.job WHERE name = 'webhook.process'`,
  );
  return rows;
};

it("saves an event and its job, once for each event", async () => {
  const payment = await createTestPayment(api.core);
  const body = checkoutWebhook(payment);
  const answers = await Promise.all([
    deliver(body),
    deliver(body),
    deliver(body),
  ]);
  expect(answers.map((answer) => answer.status)).toEqual([200, 200, 200]);

  const events = await saved();
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({
    provider: "stripe",
    dedupeKey: JSON.parse(body).id,
    eventType: "checkout.session.completed",
    payload: JSON.parse(body),
    status: "received",
    tries: 0,
  });
  expect(await queued()).toEqual([
    {
      data: {
        webhook_event_id: events[0]?.id,
        payment_id: payment.id,
        session_id: payment.providerSessionId,
      },
      retry_limit: 8,
    },
  ]);
});

it("T6: saves no event when its job can't be queued, and the next delivery works", async () => {
  const body = checkoutWebhook(await createTestPayment(api.core));
  const { send } = api.core.jobs;
  // Fails after the job is written, so both have to be undone.
  const failing = vi
    .spyOn(api.core.jobs, "send")
    .mockImplementationOnce(async (...job) => {
      await send(...job);
      throw new Error("The queue is down");
    });
  expect((await deliver(body)).status).toBe(500);
  expect(failing).toHaveBeenCalledOnce();
  expect(await saved()).toEqual([]);
  expect(await queued()).toEqual([]);

  expect((await deliver(body)).status).toBe(200);
  expect(await saved()).toHaveLength(1);
  expect(await queued()).toHaveLength(1);
});

it("T7: refuses a wrong signature and saves nothing", async () => {
  const body = checkoutWebhook(await createTestPayment(api.core));
  const signature = signWebhook(body);
  const tenMinutesAgo = Date.now() - 10 * 60 * 1000;
  for (const [sentBody, sentSignature] of [
    [body, null],
    [body, ""],
    [body, "nonsense"],
    [body, signWebhook(body, { secret: "whsec_other" })],
    [body, signWebhook(body, { sentAt: tenMinutesAgo })],
    // Any change to the body counts, also one that means the same.
    [`${body} `, signature],
    ["", signature],
  ] as const) {
    const answer = await deliver(sentBody, sentSignature);
    expect([sentSignature, answer.status]).toEqual([sentSignature, 401]);
    expect((await readJson(answer)).error.code).toBe("unauthorized");
  }
  expect(await saved()).toEqual([]);
  expect(await queued()).toEqual([]);
});

it("saves events that it doesn't use as ignored, without a job", async () => {
  const payment = await createTestPayment(api.core);
  const unknown = checkoutWebhook(payment, "customer.created");
  const notOurs = JSON.parse(checkoutWebhook(payment));
  notOurs.data.object.client_reference_id = null;
  for (const body of [unknown, JSON.stringify(notOurs)]) {
    expect((await deliver(body)).status).toBe(200);
    const [event] = await api.core.db
      .select()
      .from(webhookEvents)
      .where(eq(webhookEvents.dedupeKey, JSON.parse(body).id));
    expect(event).toMatchObject({
      status: "ignored",
      processedAt: expect.any(Date),
    });
  }
  expect(await queued()).toEqual([]);
});

it("saves a refund's event and its job", async () => {
  const { id } = await createTestRefund(api);
  expect((await deliver(refundWebhook(id))).status).toBe(200);
  const [event] = await saved();
  expect(event).toMatchObject({ status: "received" });
  expect(await queued()).toEqual([
    { data: { webhook_event_id: event?.id, refund_id: id }, retry_limit: 8 },
  ]);
});

it("ignores a refund made in Stripe's own dashboard, and logs a warning", async () => {
  const body = refundWebhook(null, "refund.created");
  expect((await deliver(body)).status).toBe(200);
  expect(await saved()).toMatchObject([{ status: "ignored" }]);
  expect(await queued()).toEqual([]);
  expect(api.logs.map((line) => JSON.parse(line))).toContainEqual(
    expect.objectContaining({ level: 40, event_id: JSON.parse(body).id }),
  );
});

it("accepts bodies up to 1 MB", async () => {
  const event = JSON.parse(
    checkoutWebhook({ id: "x", providerSessionId: "y" }),
  );
  const withSize = (bytes: number) =>
    JSON.stringify({ ...event, filler: "x".repeat(bytes) });
  expect((await deliver(withSize(900 * 1024))).status).toBe(200);
  expect((await deliver(withSize(1024 * 1024))).status).toBe(400);
  expect(await saved()).toHaveLength(1);
});

it("never logs what a webhook contains", async () => {
  const event = JSON.parse(
    checkoutWebhook({ id: "x", providerSessionId: "y" }),
  );
  event.data.object.customer_details = { email: "private@shop.example" };
  await deliver(JSON.stringify(event));
  await deliver(JSON.stringify(event), "wrong");
  vi.spyOn(api.core.jobs, "send").mockRejectedValueOnce(new Error("down"));
  await deliver(JSON.stringify({ ...event, id: "evt_other" }));
  expect(api.logs.join("")).toContain("/webhooks/stripe");
  expect(api.logs.join("")).not.toContain("private@shop.example");
});
