import type { AgentProposal } from "@workspace/db";
import { KnownError } from "./errors";
import type { Order } from "./orders";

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
