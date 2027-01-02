import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  unique,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { cents, createdAt, timestamptz } from "./columns";

/** What the model proposed. `packages/core` checks it before it is saved. */
export type AgentProposal = {
  decision: "approve" | "deny" | "escalate";
  claim: "changed_mind" | "damaged" | "wrong_item" | "not_received" | "other";
  item_skus: string[];
  amount: number;
  reason: string;
};

export const refundRequests = pgTable(
  "refund_requests",
  {
    id: text("id").primaryKey(),
    /** As sent. The order may not exist. */
    orderId: text("order_id").notNull(),
    customerId: text("customer_id").notNull(),
    message: text("message").notNull(),
    status: text("status", {
      enum: ["queued", "running", "needs_human", "approved", "denied"],
    })
      .notNull()
      .default("queued"),
    agentProposal: jsonb("agent_proposal").$type<AgentProposal>(),
    guardReasons: text("guard_reasons").array().notNull().default([]),
    amount: cents("amount"),
    currency: text("currency"),
    decisionReason: text("decision_reason"),
    /** 'agent' or a dashboard user ID. */
    decidedBy: text("decided_by"),
    model: text("model"),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    costUsd: numeric("cost_usd", { precision: 10, scale: 6 }),
    latencyMs: integer("latency_ms"),
    createdAt: createdAt(),
    decidedAt: timestamptz("decided_at"),
  },
  (t) => [
    check(
      "refund_requests_message_check",
      sql`char_length(${t.message}) <= 4000`,
    ),
    check(
      "refund_requests_status_check",
      sql`${t.status} IN ('queued', 'running', 'needs_human', 'approved', 'denied')`,
    ),
    check("refund_requests_amount_check", sql`${t.amount} > 0`),
    uniqueIndex("one_open_request_per_order")
      .on(t.orderId)
      .where(sql`${t.status} IN ('queued', 'running', 'needs_human')`),
    index("refund_requests_decided_idx")
      .on(t.decidedAt.desc().nullsFirst(), t.id.desc().nullsFirst())
      .where(sql`${t.status} IN ('approved', 'denied')`),
    // For the guard that counts a customer's automatic approvals.
    index("refund_requests_approved_idx")
      .on(t.customerId, t.decidedAt)
      .where(sql`${t.status} = 'approved'`),
  ],
);

export const agentSteps = pgTable(
  "agent_steps",
  {
    id: bigint("id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    refundRequestId: text("refund_request_id")
      .notNull()
      .references(() => refundRequests.id),
    attempt: integer("attempt").notNull(),
    step: integer("step").notNull(),
    kind: text("kind", { enum: ["tool", "decision", "error"] }).notNull(),
    toolName: text("tool_name"),
    input: jsonb("input"),
    output: jsonb("output"),
    latencyMs: integer("latency_ms"),
    createdAt: createdAt(),
  },
  (t) => [
    unique().on(t.refundRequestId, t.attempt, t.step),
    check(
      "agent_steps_kind_check",
      sql`${t.kind} IN ('tool', 'decision', 'error')`,
    ),
  ],
);
