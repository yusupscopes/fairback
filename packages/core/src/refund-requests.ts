import {
  type AgentProposal,
  agentSteps,
  orders,
  payments,
  refundRequests,
  refunds,
  type Tx,
} from "@workspace/db";
import { and, asc, eq, gt, inArray, max, ne, sql } from "drizzle-orm";
import type { PgUpdateSetSource } from "drizzle-orm/pg-core";
import type { Core } from "./context";
import { FairbackError, KnownError } from "./errors";
import { checkProposal, type GuardFacts, type Verdict } from "./guards";
import { createOnce, type Idempotency } from "./idempotency";
import { newId } from "./ids";
import type { Order } from "./orders";
import { POLICY } from "./policy";
import { proposalSchema } from "./proposal";
import { addRefund } from "./refunds";

type RequestRow = typeof refundRequests.$inferSelect;
type RequestChange = PgUpdateSetSource<typeof refundRequests>;
export type RefundRequestStatus = RequestRow["status"];
/** With the refund that came out of it, if there is one. */
export type RefundRequest = RequestRow & { refundId: string | null };

/** One tool call of the agent. */
export type AgentStep = {
  kind: "tool" | "error";
  toolName?: string;
  input?: unknown;
  output?: unknown;
  latencyMs?: number;
};
export type AgentInput = {
  message: string;
  askedAt: Date;
  /** Only finds the order in this request, and only if it belongs to this customer. */
  readOrder: () => Promise<Order | undefined>;
  /** Saves a step as soon as it is over. */
  onStep: (step: AgentStep) => Promise<void>;
};
export type AgentUsage = {
  model: string;
  inputTokens: number;
  outputTokens: number;
  /** Null if we don't know the model's price. */
  costUsd: number | null;
  latencyMs: number;
};
/** What a run used. It costs money, also if it gave no answer. */
export type AgentSpent = { lastStepMs: number; usage?: AgentUsage };
/** `problem` is why there is no proposal, in words for the person who decides. */
export type AgentAnswer = (
  | { proposal: AgentProposal; problem?: undefined }
  | { proposal?: undefined; problem: string }
) &
  AgentSpent;
/** Reads a request and proposes a decision. It throws a `ModelError` if the model can't be reached. */
export type RefundAgent = (input: AgentInput) => Promise<AgentAnswer>;
/** What the agent may use for one request. */
export const AGENT_LIMITS = { steps: 6, ms: 25_000 };

/** The model can't be reached or refused the call. It carries nothing that was sent or received. */
export class ModelError extends KnownError {
  static override readonly kind = "ModelError";
  override name = "ModelError";

  constructor(
    readonly code: string,
    readonly spent?: AgentSpent,
  ) {
    super(`The AI model failed (${code})`);
  }
}

/** Saves the request with its job. Each order has one open request at most. */
export async function createRefundRequest(
  core: Core,
  input: {
    idempotency: Idempotency;
    request: { orderId: string; customerId: string; message: string };
  },
): Promise<{ request: RefundRequest; replayed: boolean }> {
  const newRequestId = newId("rr");
  const { id, replayed } = await createOnce(
    core.db,
    input.idempotency,
    newRequestId,
    async (tx) => {
      // The unique index decides, so two requests at the same moment can't both get in.
      const saved = await tx
        .insert(refundRequests)
        .values({ id: newRequestId, ...input.request })
        .onConflictDoNothing()
        .returning({ id: refundRequests.id });
      if (saved.length === 0) {
        throw new FairbackError(
          "refund_request_open",
          "This order already has a refund request that isn't decided yet.",
        );
      }
      await core.jobs.send(tx, "refund-request.run", {
        refund_request_id: newRequestId,
      });
    },
  );
  return { request: await getRefundRequest(core, id), replayed };
}

export async function getRefundRequest(
  { db }: Pick<Core, "db">,
  id: string,
): Promise<RefundRequest> {
  const [found] = await db
    .select({ request: refundRequests, refundId: refunds.id })
    .from(refundRequests)
    .leftJoin(refunds, eq(refunds.refundRequestId, refundRequests.id))
    .where(eq(refundRequests.id, id));
  if (!found) throw new FairbackError("not_found", "No such refund request.");
  return { ...found.request, refundId: found.refundId };
}

const readOrderOf = async (
  db: Pick<Tx, "select">,
  { orderId, customerId }: RequestRow,
): Promise<Order | undefined> => {
  const [order] = await db
    .select()
    .from(orders)
    .where(and(eq(orders.id, orderId), eq(orders.customerId, customerId)));
  return order;
};

/**
 * Lets the agent read a request, and then decides. Every step is saved as it happens. The decision
 * and the refund are saved in one transaction. Throws when it should be tried again later.
 */
export async function runRefundRequest(
  core: Core,
  agent: RefundAgent,
  id: string,
  { isLastTry = false }: { isLastTry?: boolean } = {},
): Promise<void> {
  const { db } = core;
  const [request] = await db
    .update(refundRequests)
    .set({ status: "running" })
    .where(isUndecided(id))
    .returning();
  if (!request) return;

  const [last] = await db
    .select({ attempt: max(agentSteps.attempt) })
    .from(agentSteps)
    .where(eq(agentSteps.refundRequestId, id));
  const attempt = (last?.attempt ?? 0) + 1;
  let step = 0;
  const nextStep = () => ({ refundRequestId: id, attempt, step: ++step });
  const saveProblem = (problem: string, latencyMs?: number) => ({
    ...nextStep(),
    kind: "error" as const,
    output: { problem },
    latencyMs,
  });

  let answer: AgentAnswer;
  try {
    answer = await agent({
      message: request.message,
      askedAt: request.createdAt,
      readOrder: () => readOrderOf(db, request),
      onStep: async (done) => {
        await db.insert(agentSteps).values({ ...nextStep(), ...done });
      },
    });
  } catch (err) {
    const problem = "The AI model didn’t answer";
    const spent = err instanceof ModelError ? err.spent : undefined;
    await db.transaction(async (tx) => {
      await tx
        .insert(agentSteps)
        .values(saveProblem(problem, spent?.lastStepMs));
      if (isLastTry)
        await askPerson(tx, id, {
          ...withUsage(spent?.usage),
          guardReasons: [problem],
        });
      else if (spent?.usage)
        await tx
          .update(refundRequests)
          .set(withUsage(spent.usage))
          .where(isUndecided(id));
    });
    if (!isLastTry) throw err;
    core.logger.error(
      { refund_request_id: id, err },
      "The refund agent failed. A person has to decide.",
    );
    return;
  }

  const { usage, lastStepMs } = answer;
  const measured = withUsage(usage);
  const parsed = proposalSchema.safeParse(answer.proposal);
  if (!parsed.success) {
    const problem = answer.problem ?? "The agent gave no usable answer";
    await db.transaction(async (tx) => {
      await tx.insert(agentSteps).values(saveProblem(problem, lastStepMs));
      await askPerson(tx, id, { ...measured, guardReasons: [problem] });
    });
    return;
  }

  const proposal = parsed.data;
  await db.transaction(async (tx) => {
    const verdict = await decide(core, tx, request, proposal, measured);
    if (!verdict) return;
    await tx.insert(agentSteps).values({
      ...nextStep(),
      kind: "decision",
      output: {
        ...proposal,
        status: verdict.status,
        guard_reasons: verdict.reasons,
      },
      latencyMs: lastStepMs,
    });
  });
}

/** Adds to what earlier tries of this request used. */
const withUsage = (usage: AgentUsage | undefined): RequestChange => {
  if (!usage) return {};
  const { model, inputTokens, outputTokens, costUsd, latencyMs } = usage;
  const { inputTokens: input, outputTokens: output } = refundRequests;
  return {
    model,
    inputTokens: sql`coalesce(${input}, 0) + ${inputTokens}`,
    outputTokens: sql`coalesce(${output}, 0) + ${outputTokens}`,
    latencyMs: sql`coalesce(${refundRequests.latencyMs}, 0) + ${latencyMs}`,
    costUsd:
      costUsd === null
        ? null
        : sql`coalesce(${refundRequests.costUsd}, 0) + ${costUsd.toFixed(6)}::numeric`,
  };
};

const isUndecided = (id: string) =>
  and(
    eq(refundRequests.id, id),
    inArray(refundRequests.status, ["queued", "running"]),
  );

/** Leaves the decision to a person. Does nothing if there is one already. */
const askPerson = (db: Pick<Tx, "update">, id: string, values: RequestChange) =>
  db
    .update(refundRequests)
    .set({ ...values, status: "needs_human" })
    .where(isUndecided(id));

/** Runs the guards on what the database says now, and saves the result with any refund. */
async function decide(
  core: Core,
  tx: Tx,
  { id }: RequestRow,
  proposal: AgentProposal,
  measured: RequestChange,
): Promise<Verdict | undefined> {
  const [request] = await tx
    .select()
    .from(refundRequests)
    .where(and(eq(refundRequests.id, id), eq(refundRequests.status, "running")))
    .for("update");
  if (!request) return undefined;

  const { facts, paymentId } = await lockFacts(tx, request);
  const verdict = checkProposal(proposal, facts);
  const { status, reasons } = verdict;
  const result = {
    ...measured,
    agentProposal: proposal,
    guardReasons: reasons,
    status,
  };
  if (status === "needs_human") {
    await tx
      .update(refundRequests)
      .set(result)
      .where(eq(refundRequests.id, id));
    return verdict;
  }
  await tx
    .update(refundRequests)
    .set({
      ...result,
      ...(status === "approved" && {
        amount: proposal.amount,
        currency: "USD",
      }),
      decisionReason: proposal.reason,
      decidedBy: "agent",
      decidedAt: sql`now()`,
    })
    .where(eq(refundRequests.id, id));
  if (status === "approved") {
    // The guards want exactly one paid payment.
    if (!paymentId) throw new Error("An approved request has no payment");
    await addRefund(core, tx, {
      id: newId("ref"),
      paymentId,
      amount: proposal.amount,
      reason: proposal.reason,
      createdBy: "agent",
      refundRequestId: id,
      actor: "agent",
      data: { refund_request_id: id },
    });
  }
  return verdict;
}

/**
 * Reads what the guards need. The locks stay until the end of the transaction, so nothing can
 * change between the check and the refund: no other refund of these payments, and no other
 * automatic approval for this customer.
 */
async function lockFacts(
  tx: Tx,
  request: RequestRow,
): Promise<{ facts: GuardFacts; paymentId: string | undefined }> {
  const { customerId, orderId, createdAt } = request;
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${customerId}, 0))`,
  );
  const order = await readOrderOf(tx, request);
  const paid = await tx
    .select()
    .from(payments)
    .where(and(eq(payments.orderId, orderId), eq(payments.status, "succeeded")))
    .orderBy(asc(payments.id))
    .for("update");
  const [earlierRefund] = await tx
    .select({ id: refunds.id })
    .from(refunds)
    .innerJoin(payments, eq(payments.id, refunds.paymentId))
    .where(and(eq(payments.orderId, orderId), ne(refunds.status, "failed")))
    .limit(1);
  const recentApprovals = await tx.$count(
    refundRequests,
    and(
      eq(refundRequests.customerId, customerId),
      eq(refundRequests.status, "approved"),
      eq(refundRequests.decidedBy, "agent"),
      gt(
        refundRequests.decidedAt,
        sql`now() - make_interval(days => ${POLICY.automaticApprovalsDays})`,
      ),
    ),
  );
  return {
    facts: {
      askedAt: createdAt,
      order,
      paidPayments: paid.map(({ amount, amountRefundReserved }) => ({
        amountLeft: amount - amountRefundReserved,
      })),
      hasEarlierRefund: earlierRefund !== undefined,
      recentApprovals,
    },
    paymentId: paid[0]?.id,
  };
}

/** For a request whose job has used all its tries without saving anything. */
export async function giveUpRefundRequest(
  { db }: Pick<Core, "db">,
  id: string,
): Promise<void> {
  await askPerson(db, id, {
    guardReasons: ["The agent couldn’t finish this request"],
  });
}

/** `changed` is false if someone else decided first. Then nothing happened. */
export type PersonsDecision = { request: RefundRequest; changed: boolean };

/** "Approve" by a person. Makes one refund, however often it is called. */
export async function approveRefundRequest(
  core: Core,
  id: string,
  userId: string,
  { paymentId, amount }: { paymentId: string; amount: number },
): Promise<PersonsDecision> {
  const changed = await core.db.transaction(async (tx) => {
    const request = await lockForPerson(tx, id);
    if (!request) return false;
    // The money goes back to whoever paid, so it has to be this customer's own order.
    const [payment] = await tx
      .select({ id: payments.id })
      .from(payments)
      .innerJoin(orders, eq(orders.id, payments.orderId))
      .where(
        and(
          eq(payments.id, paymentId),
          eq(orders.id, request.orderId),
          eq(orders.customerId, request.customerId),
        ),
      );
    if (!payment) {
      throw new FairbackError(
        "not_found",
        "This customer has no such payment for this order.",
      );
    }
    const proposal = request.agentProposal;
    const isAsProposed =
      proposal?.decision === "approve" && proposal.amount === amount;
    const reason = isAsProposed ? proposal.reason : "Approved after a review.";
    await tx
      .update(refundRequests)
      .set({
        status: "approved",
        amount,
        currency: "USD",
        decisionReason: reason,
        decidedBy: userId,
        decidedAt: sql`now()`,
      })
      .where(eq(refundRequests.id, id));
    await addRefund(core, tx, {
      id: newId("ref"),
      paymentId,
      amount,
      reason,
      createdBy: userId,
      refundRequestId: id,
      actor: userId,
      data: { refund_request_id: id },
    });
    return true;
  });
  return { request: await getRefundRequest(core, id), changed };
}

/** "Reject" by a person. The note is the reason that the caller's app gets. */
export async function rejectRefundRequest(
  core: Pick<Core, "db">,
  id: string,
  userId: string,
  note: string,
): Promise<PersonsDecision> {
  const changed = await core.db.transaction(async (tx) => {
    if (!(await lockForPerson(tx, id))) return false;
    await tx
      .update(refundRequests)
      .set({
        status: "denied",
        decisionReason: note,
        decidedBy: userId,
        decidedAt: sql`now()`,
      })
      .where(eq(refundRequests.id, id));
    return true;
  });
  return { request: await getRefundRequest(core, id), changed };
}

/** Returns the request only if it still waits for a person. A second click waits here, then stops. */
async function lockForPerson(tx: Tx, id: string) {
  const [request] = await tx
    .select()
    .from(refundRequests)
    .where(
      and(eq(refundRequests.id, id), eq(refundRequests.status, "needs_human")),
    )
    .for("update");
  return request;
}
