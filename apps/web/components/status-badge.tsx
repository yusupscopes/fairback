import type {
  PaymentStatus,
  RefundStatus,
  WebhookStatus,
} from "@workspace/core";
import { Badge } from "@workspace/ui/components/badge";
import { cn } from "@workspace/ui/lib/utils";

type Look = {
  label: string;
  variant: "success" | "info" | "warning" | "destructive" | "secondary";
  dot?: "filled" | "ring" | "square";
};

const waiting: Look = { label: "Waiting", variant: "info", dot: "filled" };
const sending: Look = { label: "Sending", variant: "info", dot: "filled" };
const failed: Look = { label: "Failed", variant: "destructive", dot: "square" };

const paymentLooks: Record<PaymentStatus, Look> = {
  created: waiting,
  pending: waiting,
  succeeded: { label: "Paid", variant: "success", dot: "filled" },
  failed,
  expired: { label: "Expired", variant: "secondary" },
};
/** What the agent proposed. After a decision, what was decided. */
const decisionLooks: Record<
  "approve" | "deny" | "escalate" | "in_review",
  Look
> = {
  approve: { label: "Approve", variant: "success", dot: "filled" },
  deny: { label: "Deny", variant: "destructive", dot: "square" },
  escalate: { label: "Escalate", variant: "warning", dot: "ring" },
  in_review: { label: "In review", variant: "info", dot: "filled" },
};
const refundLooks: Record<RefundStatus, Look> = {
  pending: sending,
  processing: sending,
  succeeded: { label: "Sent", variant: "success", dot: "filled" },
  failed,
  needs_review: { label: "Unclear", variant: "warning", dot: "ring" },
};
const webhookLooks: Record<WebhookStatus, Look> = {
  received: { label: "Received", variant: "info", dot: "filled" },
  processed: { label: "Processed", variant: "success", dot: "filled" },
  ignored: { label: "Ignored", variant: "secondary" },
  failed,
};
const apiKeyLooks: Record<"active" | "revoked", Look> = {
  active: { label: "Active", variant: "success", dot: "filled" },
  revoked: { label: "Revoked", variant: "secondary" },
};

type Status =
  | { decision: keyof typeof decisionLooks }
  | { payment: PaymentStatus }
  | { refund: RefundStatus }
  | { webhook: WebhookStatus }
  | { apiKey: "active" | "revoked" };

function lookOf(status: Status): Look {
  if ("decision" in status) return decisionLooks[status.decision];
  if ("payment" in status) return paymentLooks[status.payment];
  if ("refund" in status) return refundLooks[status.refund];
  if ("webhook" in status) return webhookLooks[status.webhook];
  return apiKeyLooks[status.apiKey];
}

/** The table "Status badges" in design/DESIGN.md. Shape and word differ too, not only the colour. */
export function StatusBadge(status: Status) {
  const { label, variant, dot } = lookOf(status);
  return (
    <Badge variant={variant}>
      {dot && (
        <span
          aria-hidden="true"
          className={cn(
            "size-1.5 shrink-0",
            dot === "filled" && "rounded-full bg-current",
            dot === "square" && "bg-current",
            dot === "ring" && "rounded-full border-[1.5px] border-current",
          )}
        />
      )}
      {label}
    </Badge>
  );
}
