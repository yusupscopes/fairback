import type { AgentProposal } from "@workspace/db";
import { canBeSaved } from "@workspace/db/validation";
import { z } from "zod";

/** What the customer says happened. */
export const claims = [
  "changed_mind",
  "damaged",
  "wrong_item",
  "not_received",
  "other",
] as const satisfies AgentProposal["claim"][];
export type Claim = (typeof claims)[number];

const text = z.string().refine(canBeSaved, "can't be saved");

/** What the model has to answer. It is only a proposal: the guards decide. */
export const proposalSchema = z.object({
  decision: z.enum(["approve", "deny", "escalate"]),
  claim: z.enum(claims),
  item_skus: z.array(text),
  /** Whole cents. */
  amount: z.number().int().nonnegative(),
  /** Shown to the customer. */
  reason: text.max(500),
}) satisfies z.ZodType<AgentProposal>;

export type Proposal = AgentProposal;
