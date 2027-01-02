import { daysBetween, type RequestDetails } from "@workspace/core";
import { formatDollars } from "@workspace/core/money";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@workspace/ui/components/card";
import { Fact, Mono, PaymentLink } from "@/components/page";
import { StatusBadge } from "@/components/status-badge";
import { Time } from "@/components/time";
import { shortId } from "@/lib/ids";
import { nameOf } from "../payments/[id]/who";
import { ApproveDialog, CopyLink, RejectDialog } from "./decide-request";
import { deliveredText } from "./describe-step";
import { WithAmounts } from "./with-amounts";

const words = { approve: "Approve", deny: "Deny", escalate: "Ask a person" };

/** The message, what the agent recommends, and what a person can do about it. */
export function RequestCard({ details }: { details: RequestDetails }) {
  const { request, order, policy, refund, decidedByUser } = details;
  const { agentProposal: proposal, guardReasons, status } = request;
  const delivered = order
    ? deliveredText(
        order.deliveredAt && daysBetween(order.deliveredAt, request.createdAt),
        "before the request",
      )
    : "no such order";
  return (
    <Card>
      <CardHeader>
        <CardTitle title={request.id}>
          Refund request{" "}
          <span className="font-mono text-[13px]">{shortId(request.id)}</span>
        </CardTitle>
        <CardDescription className="break-words">
          {request.customerId} · {request.orderId} · {delivered}
        </CardDescription>
        <CardAction>
          <StatusBadge decision={badgeOf(details)} />
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <p className="break-words whitespace-pre-wrap">“{request.message}”</p>
        <dl className="flex flex-col gap-2.5">
          {request.decidedAt && (
            <>
              <Fact label="Decision">
                <span className="font-semibold">
                  {status === "approved" ? "Approved" : "Denied"}
                </span>{" "}
                {request.amount !== null && (
                  <Mono>{formatDollars(request.amount)}</Mono>
                )}
              </Fact>
              <Fact label="Decided by">
                {nameOf(
                  { apiKey: null, user: decidedByUser },
                  request.decidedBy ?? "",
                )}
                , <Time value={request.decidedAt} format="short" />
              </Fact>
              <Fact label="Reason">{request.decisionReason}</Fact>
            </>
          )}
          {refund && (
            <>
              <Fact label="Refund">
                <StatusBadge refund={refund.status} />
              </Fact>
              <Fact label="Payment">
                <PaymentLink id={refund.paymentId} />
              </Fact>
            </>
          )}
          {proposal && (
            <>
              <Fact label="Agent recommends">
                <span className="font-semibold">
                  {words[proposal.decision]}
                </span>{" "}
                {proposal.decision === "approve" && (
                  <Mono>{formatDollars(proposal.amount)}</Mono>
                )}
              </Fact>
              {!request.decidedAt && (
                <Fact label="Its reason">{proposal.reason}</Fact>
              )}
            </>
          )}
          {guardReasons.length > 0 && (
            <Fact
              label={
                request.decidedAt
                  ? "Why it needed a person"
                  : "Why it needs you"
              }
            >
              {guardReasons.map((reason) => (
                <span key={reason} className="block">
                  <WithAmounts>{reason}</WithAmounts>
                </span>
              ))}
            </Fact>
          )}
          {policy && <Fact label="Policy">{policy.rule}</Fact>}
        </dl>
      </CardContent>
      <CardFooter>
        {status === "needs_human" && (
          <>
            <ApproveDialog
              requestId={request.id}
              customerId={request.customerId}
              payments={details.payments.filter(
                ({ amountLeft }) => amountLeft > 0,
              )}
              suggested={details.suggestedAmount}
            />
            <RejectDialog requestId={request.id} />
          </>
        )}
        <CopyLink requestId={request.id} />
      </CardFooter>
    </Card>
  );
}

function badgeOf({ request }: RequestDetails) {
  if (request.status === "queued" || request.status === "running")
    return "in_review";
  if (request.status === "approved") return "approve";
  if (request.status === "denied") return "deny";
  return request.agentProposal?.decision ?? "escalate";
}
