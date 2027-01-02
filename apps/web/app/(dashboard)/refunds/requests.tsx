import type { DecidedRequest, RequestToApprove } from "@workspace/core";
import { formatDollars } from "@workspace/core/money";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui/components/table";
import Link from "next/link";
import { Mono, PhoneRow, PhoneRows } from "@/components/page";
import { StatusBadge } from "@/components/status-badge";
import { Time } from "@/components/time";
import { shortId } from "@/lib/ids";
import { hrefOf } from "@/lib/search-params";
import { nameOf } from "../payments/[id]/who";

const RowLink = ({ id }: { id: string }) => (
  <Link
    href={hrefOf("/refunds", { request: id })}
    title={id}
    className="rounded-sm font-mono text-[13px] after:absolute after:inset-0"
  >
    {shortId(id)}
  </Link>
);

/** The caller's own ID, which can be long. */
const CustomerId = ({ id }: { id: string }) => (
  <span
    title={id}
    className="inline-block max-w-40 truncate align-bottom font-mono text-[13px]"
  >
    {id}
  </span>
);

const Dollars = ({ cents }: { cents: number | null }) => (
  <Mono>{cents === null ? "—" : formatDollars(cents)}</Mono>
);

/** What the agent wants to pay. If it wants to pay nothing, what the whole order cost. */
const amountOf = ({ agentProposal, orderTotal }: RequestToApprove) =>
  agentProposal?.decision === "approve" ? agentProposal.amount : orderTotal;

export const RequestTable = ({
  requests,
  shownId,
}: {
  requests: RequestToApprove[];
  shownId: string;
}) => (
  <Table className="max-md:hidden">
    <TableHeader>
      <TableRow>
        <TableHead>Request</TableHead>
        <TableHead>Customer</TableHead>
        <TableHead>Agent recommends</TableHead>
        <TableHead className="text-right">Amount</TableHead>
        <TableHead className="text-right">Waiting</TableHead>
      </TableRow>
    </TableHeader>
    <TableBody>
      {requests.map((request) => (
        <TableRow
          key={request.id}
          className="relative"
          data-state={request.id === shownId ? "selected" : undefined}
        >
          <TableCell>
            <RowLink id={request.id} />
          </TableCell>
          <TableCell>
            <CustomerId id={request.customerId} />
          </TableCell>
          <TableCell>
            <StatusBadge
              decision={request.agentProposal?.decision ?? "escalate"}
            />
          </TableCell>
          <TableCell className="text-right">
            <Dollars cents={amountOf(request)} />
          </TableCell>
          <TableCell className="text-right">
            <Mono>
              <Time value={request.createdAt} format="waiting" />
            </Mono>
          </TableCell>
        </TableRow>
      ))}
    </TableBody>
  </Table>
);

export const RequestLines = ({
  requests,
}: {
  requests: RequestToApprove[];
}) => (
  <PhoneRows>
    {requests.map((request) => (
      <PhoneRow
        key={request.id}
        title={<RowLink id={request.id} />}
        detail={
          <>
            {request.customerId} · waiting{" "}
            <Time value={request.createdAt} format="waiting" />
          </>
        }
        value={<Dollars cents={amountOf(request)} />}
        status={
          <StatusBadge
            decision={request.agentProposal?.decision ?? "escalate"}
          />
        }
      />
    ))}
  </PhoneRows>
);

const decisionOf = ({ status }: DecidedRequest) =>
  status === "approved" ? "approve" : "deny";

export const DecidedTable = ({ requests }: { requests: DecidedRequest[] }) => (
  <Table className="max-md:hidden">
    <TableHeader>
      <TableRow>
        <TableHead>Request</TableHead>
        <TableHead>Customer</TableHead>
        <TableHead>Decision</TableHead>
        <TableHead>Decided by</TableHead>
        <TableHead>Refund</TableHead>
        <TableHead className="text-right">Amount</TableHead>
        <TableHead className="text-right">Decided</TableHead>
      </TableRow>
    </TableHeader>
    <TableBody>
      {requests.map((request) => (
        <TableRow key={request.id} className="relative">
          <TableCell>
            <RowLink id={request.id} />
          </TableCell>
          <TableCell>
            <CustomerId id={request.customerId} />
          </TableCell>
          <TableCell>
            <StatusBadge decision={decisionOf(request)} />
          </TableCell>
          <TableCell>
            {nameOf(
              { apiKey: null, user: request.decidedByUser },
              request.decidedBy ?? "",
            )}
          </TableCell>
          <TableCell>
            {request.refundStatus ? (
              <StatusBadge refund={request.refundStatus} />
            ) : (
              "—"
            )}
          </TableCell>
          <TableCell className="text-right">
            <Dollars cents={request.amount} />
          </TableCell>
          <TableCell className="text-right">
            {request.decidedAt && (
              <Time value={request.decidedAt} format="short" />
            )}
          </TableCell>
        </TableRow>
      ))}
    </TableBody>
  </Table>
);

export const DecidedLines = ({ requests }: { requests: DecidedRequest[] }) => (
  <PhoneRows>
    {requests.map((request) => (
      <PhoneRow
        key={request.id}
        title={<RowLink id={request.id} />}
        detail={
          <>
            {request.customerId}
            {request.decidedAt && (
              <>
                {" · "}
                <Time value={request.decidedAt} format="short" />
              </>
            )}
          </>
        }
        value={<Dollars cents={request.amount} />}
        status={<StatusBadge decision={decisionOf(request)} />}
      />
    ))}
  </PhoneRows>
);
