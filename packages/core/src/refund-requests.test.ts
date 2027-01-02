import { randomUUID } from "node:crypto";
import {
  type AgentProposal,
  agentSteps,
  orders,
  payments,
  refundRequests,
  refunds,
  timelineEvents,
} from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { FairbackError } from "./errors";
import {
  type AgentInput,
  approveRefundRequest,
  createRefundRequest,
  getRefundRequest,
  giveUpRefundRequest,
  ModelError,
  type RefundAgent,
  rejectRefundRequest,
  runRefundRequest,
} from "./refund-requests";
import { markRefundFailed } from "./refunds";
import {
  createPaidOrder,
  createTestCore,
  createTestPayment,
  createTestRefund,
  type TestCore,
} from "./testing";

let test: TestCore;
beforeAll(async () => {
  test = await createTestCore();
});
afterAll(() => test.close());

const approve: AgentProposal = {
  decision: "approve",
  claim: "damaged",
  item_skus: ["mug"],
  amount: 2400,
  reason: "The mug arrived broken.",
};
const usage = {
  model: "fake-model",
  inputTokens: 900,
  outputTokens: 80,
  costUsd: 0.0012,
  latencyMs: 2300,
};
/** An agent that looks at the order, and then always answers the same. */
const agentThatSays =
  (proposal: AgentProposal): RefundAgent =>
  async ({ readOrder, onStep }: AgentInput) => {
    const order = await readOrder();
    await onStep({
      kind: "tool",
      toolName: "get_order",
      output: { found: order !== undefined },
      latencyMs: 240,
    });
    return { proposal, lastStepMs: 1900, usage };
  };

const ask = (
  order: { id: string; customerId: string },
  change: { customerId?: string; key?: string; message?: string } = {},
) =>
  createRefundRequest(test.core, {
    idempotency: { key: change.key ?? randomUUID(), requestHash: "hash" },
    request: {
      orderId: order.id,
      customerId: change.customerId ?? order.customerId,
      message: change.message ?? "My mug arrived broken.",
    },
  });
const jobsFor = async (field: string, id: string) => {
  const { rows } = await test.core.db.execute<{ name: string }>(sql`
    SELECT name FROM pgboss.job WHERE data->>${field} = ${id}`);
  return rows.map(({ name }) => name);
};
const read = async (id: string) => {
  const [request] = await test.core.db
    .select()
    .from(refundRequests)
    .where(eq(refundRequests.id, id));
  return request;
};
const refundsOf = (paymentId: string) =>
  test.core.db.select().from(refunds).where(eq(refunds.paymentId, paymentId));
const stepsOf = (id: string) =>
  test.core.db
    .select()
    .from(agentSteps)
    .where(eq(agentSteps.refundRequestId, id))
    .orderBy(agentSteps.attempt, agentSteps.step);
/** A request that the agent has left to a person. */
async function askForPerson(
  change: Parameters<typeof createPaidOrder>[1] = {},
) {
  const { order, payment } = await createPaidOrder(test, change);
  const { request } = await ask(order);
  await runRefundRequest(
    test.core,
    agentThatSays({ ...approve, decision: "escalate", amount: 0 }),
    request.id,
  );
  return { order, payment, request };
}

it("saves a request together with its job", async () => {
  const { order } = await createPaidOrder(test);
  const { request, replayed } = await ask(order);
  expect(replayed).toBe(false);
  expect(request).toMatchObject({
    id: expect.stringMatching(/^rr_[0-9a-f]{32}$/),
    orderId: order.id,
    status: "queued",
    refundId: null,
  });
  expect(await jobsFor("refund_request_id", request.id)).toEqual([
    "refund-request.run",
  ]);
});

it("the same key gives the same request, and a second open request is refused", async () => {
  const { order } = await createPaidOrder(test);
  const key = randomUUID();
  const answers = await Promise.all(
    Array.from({ length: 5 }, () => ask(order, { key })),
  );
  const ids = new Set(answers.map(({ request }) => request.id));
  expect(ids.size).toBe(1);

  const secondKey = randomUUID();
  await expect(ask(order, { key: secondKey })).rejects.toMatchObject({
    code: "refund_request_open",
  });
  // The refused request saved nothing, so its key works later.
  const [id = ""] = ids;
  await runRefundRequest(test.core, agentThatSays(approve), id);
  expect((await ask(order, { key: secondKey })).replayed).toBe(false);
});

it("two requests for one order at the same moment: one wins", async () => {
  const { order } = await createPaidOrder(test);
  const results = await Promise.allSettled(
    Array.from({ length: 5 }, () => ask(order)),
  );
  expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(
    1,
  );
});

it("an approved proposal becomes a refund, with every step saved", async () => {
  const { order, payment } = await createPaidOrder(test);
  const { request } = await ask(order);
  await runRefundRequest(test.core, agentThatSays(approve), request.id);

  const [refund] = await refundsOf(payment.id);
  expect(await getRefundRequest(test.core, request.id)).toMatchObject({
    status: "approved",
    amount: 2400,
    currency: "USD",
    decidedBy: "agent",
    decisionReason: approve.reason,
    agentProposal: approve,
    guardReasons: [],
    refundId: refund?.id,
    decidedAt: expect.any(Date),
    ...usage,
    costUsd: "0.001200",
  });
  expect(refund).toMatchObject({
    refundRequestId: request.id,
    amount: 2400,
    status: "pending",
    createdBy: "agent",
    reason: approve.reason,
  });
  expect(await jobsFor("refund_id", refund?.id ?? "")).toEqual([
    "refund.execute",
  ]);
  const events = await test.core.db
    .select()
    .from(timelineEvents)
    .where(eq(timelineEvents.refundId, refund?.id ?? ""));
  expect(events).toMatchObject([
    {
      type: "refund.created",
      actor: "agent",
      data: { refund_request_id: request.id },
    },
  ]);
  expect(await stepsOf(request.id)).toMatchObject([
    {
      attempt: 1,
      step: 1,
      kind: "tool",
      toolName: "get_order",
      latencyMs: 240,
    },
    {
      attempt: 1,
      step: 2,
      kind: "decision",
      latencyMs: 1900,
      output: { ...approve, status: "approved", guard_reasons: [] },
    },
  ]);
});

it("a denied request pays nothing", async () => {
  const { order, payment } = await createPaidOrder(test, {
    deliveredDaysAgo: 31,
  });
  const { request } = await ask(order);
  const deny = { ...approve, decision: "deny" as const, amount: 0 };
  await runRefundRequest(test.core, agentThatSays(deny), request.id);
  expect(await read(request.id)).toMatchObject({
    status: "denied",
    amount: null,
    decidedBy: "agent",
    decisionReason: approve.reason,
  });
  expect(await refundsOf(payment.id)).toEqual([]);
});

it("counts the days up to the request, however late the agent runs", async () => {
  const { order } = await createPaidOrder(test, { deliveredDaysAgo: 40 });
  const { request } = await ask(order);
  await test.core.db
    .update(refundRequests)
    .set({ createdAt: sql`now() - interval '12 days'` })
    .where(eq(refundRequests.id, request.id));
  await runRefundRequest(test.core, agentThatSays(approve), request.id);
  expect((await read(request.id))?.status).toBe("approved");
});

it("another customer's order can't be opened or refunded", async () => {
  const { order, payment } = await createPaidOrder(test);
  const { request } = await ask(order, { customerId: "cust_thief" });
  await runRefundRequest(test.core, agentThatSays(approve), request.id);
  expect(await read(request.id)).toMatchObject({
    status: "needs_human",
    guardReasons: ["This customer has no such order"],
  });
  const [step] = await stepsOf(request.id);
  expect(step?.output).toEqual({ found: false });
  // A person can't do it from this request either.
  await expect(
    approveRefundRequest(test.core, request.id, "user_1", {
      paymentId: payment.id,
      amount: 100,
    }),
  ).rejects.toMatchObject({ code: "not_found" });
  expect(await refundsOf(payment.id)).toEqual([]);
});

it("asks a person if the order already has a refund, unless that one failed", async () => {
  const { order, payment } = await createPaidOrder(test);
  const earlier = await createTestRefund(test, { paymentId: payment.id });
  const first = await ask(order);
  await runRefundRequest(test.core, agentThatSays(approve), first.request.id);
  expect(await read(first.request.id)).toMatchObject({
    status: "needs_human",
    guardReasons: ["This order already has a refund"],
  });

  await rejectRefundRequest(test.core, first.request.id, "user_1", "Not now.");
  await test.core.db
    .update(refunds)
    .set({ status: "needs_review" })
    .where(eq(refunds.id, earlier.id));
  await test.core.db
    .update(refunds)
    .set({ updatedAt: sql`now() - interval '2 minutes'` })
    .where(eq(refunds.id, earlier.id));
  await markRefundFailed(test.core, earlier.id, "user_1");
  const second = await ask(order);
  await runRefundRequest(test.core, agentThatSays(approve), second.request.id);
  expect((await read(second.request.id))?.status).toBe("approved");
});

it("asks a person if the order was paid twice, and that person picks the payment", async () => {
  const { order, payment } = await createPaidOrder(test);
  const other = await createPaidOrder(test);
  await test.core.db
    .update(payments)
    .set({ orderId: order.id })
    .where(eq(payments.id, other.payment.id));
  const { request } = await ask(order);
  await runRefundRequest(test.core, agentThatSays(approve), request.id);
  expect(await read(request.id)).toMatchObject({
    status: "needs_human",
    guardReasons: ["The order has more than one paid payment"],
  });
  await approveRefundRequest(test.core, request.id, "user_1", {
    paymentId: other.payment.id,
    amount: 2400,
  });
  expect(await refundsOf(payment.id)).toEqual([]);
  expect(await refundsOf(other.payment.id)).toHaveLength(1);
});

it("approves 2 requests of one customer in 30 days, also when 6 run at once", async () => {
  const customerId = `cust_${randomUUID()}`;
  const requests = [];
  for (let index = 0; index < 6; index++) {
    const { order } = await createPaidOrder(test, { customerId });
    requests.push((await ask(order)).request);
  }
  await Promise.all(
    requests.map(({ id }) =>
      runRefundRequest(test.core, agentThatSays(approve), id),
    ),
  );
  const after = await Promise.all(requests.map(({ id }) => read(id)));
  const approved = after.filter((request) => request?.status === "approved");
  expect(approved).toHaveLength(2);

  // 30 days later, there is room again.
  await test.core.db
    .update(refundRequests)
    .set({ decidedAt: sql`now() - interval '31 days'` })
    .where(eq(refundRequests.customerId, customerId));
  const { order } = await createPaidOrder(test, { customerId });
  const { request } = await ask(order);
  await runRefundRequest(test.core, agentThatSays(approve), request.id);
  expect((await read(request.id))?.status).toBe("approved");
});

it("running a request again, or twice at once, never makes a second refund", async () => {
  const { order, payment } = await createPaidOrder(test);
  const { request } = await ask(order);
  await Promise.allSettled(
    Array.from({ length: 4 }, () =>
      runRefundRequest(test.core, agentThatSays(approve), request.id),
    ),
  );
  await runRefundRequest(test.core, agentThatSays(approve), request.id);
  expect((await read(request.id))?.status).toBe("approved");
  expect(await refundsOf(payment.id)).toHaveLength(1);
});

it("a slow run can't change what another run has decided", async () => {
  const { order, payment } = await createPaidOrder(test);
  const { request } = await ask(order);
  const isStuck = Promise.withResolvers<void>();
  const goOn = Promise.withResolvers<void>();
  // It has saved a step, so the other run is a new attempt, and their steps don't collide.
  const slowly: RefundAgent = async (input) => {
    const answer = await agentThatSays(approve)(input);
    isStuck.resolve();
    await goOn.promise;
    return answer;
  };
  const slow = runRefundRequest(test.core, slowly, request.id);
  await isStuck.promise;
  await runRefundRequest(test.core, agentThatSays(approve), request.id);
  const decided = await read(request.id);
  expect(decided?.status).toBe("approved");

  goOn.resolve();
  await slow;
  expect(await read(request.id)).toEqual(decided);
  expect(await refundsOf(payment.id)).toHaveLength(1);
  const decisions = (await stepsOf(request.id)).filter(
    ({ kind }) => kind === "decision",
  );
  expect(decisions).toHaveLength(1);
});

it("a second payment that nobody paid changes nothing", async () => {
  const { order, payment } = await createPaidOrder(test);
  await createTestPayment(test.core, {
    orderId: order.id,
    customerId: order.customerId,
  });
  const { request } = await ask(order);
  await runRefundRequest(test.core, agentThatSays(approve), request.id);
  expect((await read(request.id))?.status).toBe("approved");
  expect(await refundsOf(payment.id)).toHaveLength(1);
});

it("a person's approvals don't count for the limit of automatic ones", async () => {
  const customerId = `cust_${randomUUID()}`;
  for (let index = 0; index < 2; index++) {
    const { payment, request } = await askForPerson({ customerId });
    await approveRefundRequest(test.core, request.id, "user_1", {
      paymentId: payment.id,
      amount: 2400,
    });
  }
  const { order } = await createPaidOrder(test, { customerId });
  const { request } = await ask(order);
  await runRefundRequest(test.core, agentThatSays(approve), request.id);
  expect((await read(request.id))?.status).toBe("approved");
});

it("if the refund can't be queued, the decision isn't saved either", async () => {
  const { order, payment } = await createPaidOrder(test);
  const { request } = await ask(order);
  const broken = {
    ...test.core,
    jobs: { ...test.core.jobs, send: () => Promise.reject(new Error("full")) },
  };
  await expect(
    runRefundRequest(broken, agentThatSays(approve), request.id),
  ).rejects.toThrow("full");
  expect((await read(request.id))?.status).toBe("running");
  expect(await refundsOf(payment.id)).toEqual([]);
  expect(await stepsOf(request.id)).toHaveLength(1);

  await runRefundRequest(test.core, agentThatSays(approve), request.id);
  expect((await read(request.id))?.status).toBe("approved");
  expect((await stepsOf(request.id)).map(({ attempt }) => attempt)).toEqual([
    1, 2, 2,
  ]);
});

it("no usable answer goes to a person right away", async () => {
  const { order } = await createPaidOrder(test);
  const { request } = await ask(order);
  const lost: RefundAgent = async () => ({
    problem: "The agent ran out of time",
    lastStepMs: 25_000,
    usage,
  });
  await runRefundRequest(test.core, lost, request.id);
  expect(await read(request.id)).toMatchObject({
    status: "needs_human",
    agentProposal: null,
    guardReasons: ["The agent ran out of time"],
    model: "fake-model",
  });
  expect(await stepsOf(request.id)).toMatchObject([
    { kind: "error", output: { problem: "The agent ran out of time" } },
  ]);
});

it("checks the form of a proposal itself", async () => {
  const { order, payment } = await createPaidOrder(test);
  const { request } = await ask(order);
  const odd = { ...approve, amount: 10.5 };
  await runRefundRequest(test.core, agentThatSays(odd), request.id);
  expect(await read(request.id)).toMatchObject({
    status: "needs_human",
    agentProposal: null,
    guardReasons: ["The agent gave no usable answer"],
  });
  expect(await refundsOf(payment.id)).toEqual([]);
});

it("tries again after a model error, and asks a person after the last try", async () => {
  const { order } = await createPaidOrder(test);
  const { request } = await ask(order);
  const broken: RefundAgent = () => Promise.reject(new Error("status_500"));
  await expect(runRefundRequest(test.core, broken, request.id)).rejects.toThrow(
    "status_500",
  );
  expect((await read(request.id))?.status).toBe("running");

  await runRefundRequest(test.core, broken, request.id, { isLastTry: true });
  expect(await read(request.id)).toMatchObject({
    status: "needs_human",
    guardReasons: ["The AI model didn’t answer"],
  });
  expect((await stepsOf(request.id)).map(({ kind }) => kind)).toEqual([
    "error",
    "error",
  ]);
});

it("adds up what every try used, also the failed ones", async () => {
  const { order } = await createPaidOrder(test);
  const { request } = await ask(order);
  const broken: RefundAgent = () =>
    Promise.reject(new ModelError("status_500", { lastStepMs: 700, usage }));
  await expect(runRefundRequest(test.core, broken, request.id)).rejects.toThrow(
    "status_500",
  );
  expect(await read(request.id)).toMatchObject({
    status: "running",
    inputTokens: 900,
    costUsd: "0.001200",
  });

  await runRefundRequest(test.core, agentThatSays(approve), request.id);
  expect(await read(request.id)).toMatchObject({
    status: "approved",
    model: "fake-model",
    inputTokens: 1800,
    outputTokens: 160,
    costUsd: "0.002400",
    latencyMs: 4600,
  });
  const [failed] = await stepsOf(request.id);
  expect(failed).toMatchObject({ kind: "error", latencyMs: 700 });
});

it("keeps what the last try used when the model never answers", async () => {
  const { order } = await createPaidOrder(test);
  const { request } = await ask(order);
  const broken: RefundAgent = () =>
    Promise.reject(new ModelError("status_500", { lastStepMs: 700, usage }));
  await runRefundRequest(test.core, broken, request.id, { isLastTry: true });
  expect(await read(request.id)).toMatchObject({
    status: "needs_human",
    guardReasons: ["The AI model didn’t answer"],
    costUsd: "0.001200",
  });
});

it("a request whose job died goes to a person, and a decided one stays", async () => {
  const { order } = await createPaidOrder(test);
  const { request } = await ask(order);
  await giveUpRefundRequest(test.core, request.id);
  expect((await read(request.id))?.status).toBe("needs_human");
  await rejectRefundRequest(test.core, request.id, "user_1", "No.");
  await giveUpRefundRequest(test.core, request.id);
  expect((await read(request.id))?.status).toBe("denied");
});

it("a person approves with another amount, and 5 clicks make one refund", async () => {
  const { payment, request } = await askForPerson();
  const results = await Promise.all(
    Array.from({ length: 5 }, () =>
      approveRefundRequest(test.core, request.id, "user_1", {
        paymentId: payment.id,
        amount: 1500,
      }),
    ),
  );
  expect(results.filter(({ changed }) => changed)).toHaveLength(1);
  expect(await read(request.id)).toMatchObject({
    status: "approved",
    amount: 1500,
    decidedBy: "user_1",
    decisionReason: "Approved after a review.",
  });
  expect(await refundsOf(payment.id)).toMatchObject([
    { amount: 1500, createdBy: "user_1", refundRequestId: request.id },
  ]);
});

it("a person's approval keeps the agent's reason only if nothing changed", async () => {
  const { order, payment } = await createPaidOrder(test, { mugPrice: 7000 });
  const { request } = await ask(order);
  const proposal = { ...approve, amount: 7000 };
  await runRefundRequest(test.core, agentThatSays(proposal), request.id);
  expect((await read(request.id))?.guardReasons).toEqual([
    "Above the $50.00 automatic limit",
  ]);
  await approveRefundRequest(test.core, request.id, "user_1", {
    paymentId: payment.id,
    amount: 7000,
  });
  expect((await read(request.id))?.decisionReason).toBe(approve.reason);
});

it("a person can't refund more than is left, and the request stays open", async () => {
  const { payment, request } = await askForPerson();
  await expect(
    approveRefundRequest(test.core, request.id, "user_1", {
      paymentId: payment.id,
      amount: payment.amount + 1,
    }),
  ).rejects.toMatchObject({ code: "refund_exceeds_payment" });
  expect((await read(request.id))?.status).toBe("needs_human");
});

it("a person can't approve with a payment of another order", async () => {
  const { request } = await askForPerson();
  const other = await createPaidOrder(test);
  await expect(
    approveRefundRequest(test.core, request.id, "user_1", {
      paymentId: other.payment.id,
      amount: 100,
    }),
  ).rejects.toMatchObject({ code: "not_found" });
  expect(await refundsOf(other.payment.id)).toEqual([]);
});

it("approve and reject at the same moment: only one counts", async () => {
  const { payment, request } = await askForPerson();
  const [approved, rejected] = await Promise.all([
    approveRefundRequest(test.core, request.id, "user_1", {
      paymentId: payment.id,
      amount: 1000,
    }),
    rejectRefundRequest(test.core, request.id, "user_2", "No receipt."),
  ]);
  expect(approved.changed).not.toBe(rejected.changed);
  const after = await read(request.id);
  expect(after?.status).toBe(approved.changed ? "approved" : "denied");
  expect(await refundsOf(payment.id)).toHaveLength(approved.changed ? 1 : 0);
});

it("a person can't decide while the agent is still working", async () => {
  const { order, payment } = await createPaidOrder(test);
  const { request } = await ask(order);
  const answer = await approveRefundRequest(test.core, request.id, "user_1", {
    paymentId: payment.id,
    amount: 100,
  });
  expect(answer.changed).toBe(false);
  expect(await refundsOf(payment.id)).toEqual([]);
});

it("an order that doesn't exist is still a request", async () => {
  const { request } = await ask({ id: "ord_unknown", customerId: "cust_1" });
  await runRefundRequest(test.core, agentThatSays(approve), request.id);
  expect((await read(request.id))?.status).toBe("needs_human");
  await expect(
    getRefundRequest(test.core, "rr_unknown"),
  ).rejects.toBeInstanceOf(FairbackError);
  expect(await test.core.db.$count(orders, eq(orders.id, "ord_unknown"))).toBe(
    0,
  );
});
