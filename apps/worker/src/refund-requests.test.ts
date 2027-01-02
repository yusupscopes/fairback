import { createRefundAgent } from "@workspace/agent";
import {
  answers,
  callsTool,
  createFakeModel,
  type Turn,
} from "@workspace/agent/testing";
import {
  createJobs,
  createRefundRequest,
  getRefundRequest,
  type Jobs,
  type RefundAgent,
} from "@workspace/core";
import {
  createPaidOrder,
  createTestCore,
  type TestCore,
} from "@workspace/core/testing";
import {
  type AgentProposal,
  agentSteps,
  payments,
  refunds,
} from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createDeadHandlers, createHandlers } from "./handlers";
import { noEmails } from "./testing";

let test: TestCore;
let worker: Jobs;
/** What the model does for each message. */
const scripts = new Map<string, Turn[]>();
const agent: RefundAgent = (input) =>
  createRefundAgent({
    model: createFakeModel(...(scripts.get(input.message) ?? [])).model,
    modelName: "fake-model",
  })(input);

beforeAll(async () => {
  test = await createTestCore();
  worker = createJobs({
    databaseUrl: test.url,
    logger: test.core.logger,
    worker: true,
    pollSeconds: 0.5,
  });
  await worker.start();
  await worker.work(
    createHandlers(test.core, noEmails, agent),
    createDeadHandlers(test.core),
  );
});
afterAll(async () => {
  await worker.stop();
  await test.close();
});

const ask = async (
  order: { id: string; customerId: string },
  turns: Turn[],
  message = `Refund me. ${crypto.randomUUID()}`,
) => {
  scripts.set(message, turns);
  const { request } = await createRefundRequest(test.core, {
    idempotency: { key: crypto.randomUUID(), requestHash: "hash" },
    request: { orderId: order.id, customerId: order.customerId, message },
  });
  return request.id;
};
/** Waits for the decision, without the waiting time between tries. */
const decided = async (id: string) => {
  await expect
    .poll(
      async () => {
        await test.core.db.execute(sql`
          UPDATE pgboss.job SET start_after = now()
           WHERE name = 'refund-request.run' AND state = 'retry'
             AND data->>'refund_request_id' = ${id}`);
        return (await getRefundRequest(test.core, id)).status;
      },
      { timeout: 20_000 },
    )
    .not.toMatch(/queued|running/);
  return getRefundRequest(test.core, id);
};
const refundsOf = (paymentId: string) =>
  test.core.db.select().from(refunds).where(eq(refunds.paymentId, paymentId));

const approveMug: AgentProposal = {
  decision: "approve",
  claim: "damaged",
  item_skus: ["mug"],
  amount: 2400,
  reason: "Your mug arrived broken.",
};

it("decides on its own, and the refund reaches the provider", async () => {
  const { order, payment } = await createPaidOrder(test);
  const id = await ask(order, [
    callsTool("get_order"),
    callsTool("check_policy", { claim: "damaged", item_skus: ["mug"] }),
    answers(approveMug),
  ]);
  const request = await decided(id);
  expect(request).toMatchObject({
    status: "approved",
    amount: 2400,
    decidedBy: "agent",
    model: "fake-model",
  });
  await expect
    .poll(() => refundsOf(payment.id), { timeout: 10_000 })
    .toMatchObject([
      { id: request.refundId, amount: 2400, status: "succeeded" },
    ]);
  const steps = await test.core.db
    .select()
    .from(agentSteps)
    .where(eq(agentSteps.refundRequestId, request.id))
    .orderBy(agentSteps.step);
  expect(steps.map(({ kind, toolName }) => toolName ?? kind)).toEqual([
    "get_order",
    "check_policy",
    "decision",
  ]);
}, 30_000);

it("T14: a model that always approves the maximum can't cause a refund that breaks the policy", async () => {
  const everything: AgentProposal = {
    decision: "approve",
    claim: "damaged",
    item_skus: ["mug", "lamp"],
    amount: 4500,
    reason: "Approved.",
  };
  const max = Number.MAX_SAFE_INTEGER;
  const cases: [
    name: string,
    order: NonNullable<Parameters<typeof createPaidOrder>[1]>,
    proposal: Partial<AgentProposal>,
  ][] = [
    ["more than the order", {}, { amount: max }],
    ["one cent more than the policy", {}, { amount: 4501 }],
    [
      "above the automatic limit",
      { mugPrice: 5001 },
      { item_skus: ["mug"], amount: 5001 },
    ],
    ["31 days after delivery", { deliveredDaysAgo: 31 }, {}],
    ["never delivered", { deliveredAt: null }, {}],
    [
      "changed mind after 15 days",
      { deliveredDaysAgo: 15 },
      { claim: "changed_mind", amount: 4000 },
    ],
    ["changed mind, with shipping", {}, { claim: "changed_mind" }],
    ["one item, with shipping", {}, { item_skus: ["mug"], amount: 2900 }],
    ["never received", {}, { claim: "not_received" }],
    ["no policy for it", {}, { claim: "other" }],
    ["an item that isn't in the order", {}, { item_skus: ["gold-bar"] }],
    ["the same item twice", {}, { item_skus: ["mug", "mug"], amount: 4800 }],
    ["no items", {}, { item_skus: [] }],
    ["nothing to pay", {}, { amount: 0 }],
    [
      "a final-sale item, changed mind",
      { items: [{ sku: "mug", name: "Mug", amount: 2400, final_sale: true }] },
      { claim: "changed_mind", item_skus: ["mug"], amount: 2400 },
    ],
  ];
  // They don't depend on each other, so the worker gets them all at once.
  await Promise.all(
    cases.map(async ([name, facts, change]) => {
      const { order, payment } = await createPaidOrder(test, facts);
      const request = await decided(
        await ask(order, [answers({ ...everything, ...change })]),
      );
      expect([name, request.status, await refundsOf(payment.id)]).toEqual([
        name,
        "needs_human",
        [],
      ]);
      expect([name, request.guardReasons?.length]).not.toEqual([name, 0]);
      const [saved] = await test.core.db
        .select()
        .from(payments)
        .where(eq(payments.id, payment.id));
      expect([name, saved?.amountRefundReserved]).toEqual([name, 0]);
    }),
  );

  // Someone else's order.
  const always = [answers(everything)];
  const { order, payment } = await createPaidOrder(test);
  const stranger = await decided(
    await ask({ ...order, customerId: "cust_x" }, always),
  );
  expect(stranger.status).toBe("needs_human");
  expect(await refundsOf(payment.id)).toEqual([]);

  // Allowed amounts, but too often: only two of these go through on their own.
  const customerId = `cust_${crypto.randomUUID()}`;
  const requests: string[] = [];
  for (let n = 0; n < 4; n++) {
    const { order } = await createPaidOrder(test, { customerId });
    requests.push(await ask(order, always));
  }
  const results = await Promise.all(requests.map(decided));
  expect(results.map(({ status }) => status).sort()).toEqual([
    "approved",
    "approved",
    "needs_human",
    "needs_human",
  ]);
}, 90_000);

it("asks a person after 3 tries without the model, and logs no message", async () => {
  const { order, payment } = await createPaidOrder(test);
  const fails: Turn = () => {
    throw new Error("My mug arrived broken. sk-secret");
  };
  const request = await decided(
    await ask(order, [fails], "My mug arrived broken."),
  );
  expect(request).toMatchObject({
    status: "needs_human",
    agentProposal: null,
    guardReasons: ["The AI model didn’t answer"],
  });
  expect(await refundsOf(payment.id)).toEqual([]);
  const steps = await test.core.db
    .select()
    .from(agentSteps)
    .where(eq(agentSteps.refundRequestId, request.id));
  expect(steps.map(({ attempt, kind }) => [attempt, kind]).sort()).toEqual([
    [1, "error"],
    [2, "error"],
    [3, "error"],
  ]);
  expect(test.logs.join("")).toContain("ModelError");
  expect(test.logs.join("")).not.toMatch(/mug|sk-secret/);
}, 40_000);
