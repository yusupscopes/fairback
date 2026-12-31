import { listRefundsInReview, type RefundInReview } from "@workspace/core";
import { formatDollars } from "@workspace/core/money";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@workspace/ui/components/alert";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@workspace/ui/components/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui/components/table";
import type { Metadata } from "next";
import Link from "next/link";
import { ActionButton } from "@/components/action-button";
import { FilterLinks } from "@/components/filter-links";
import { ListEmpty } from "@/components/list-empty";
import {
  Fact,
  ListAndDetail,
  ListBox,
  Mono,
  PageHeader,
  PaymentLink,
  PhoneRow,
  PhoneRows,
} from "@/components/page";
import { StatusBadge } from "@/components/status-badge";
import { Time } from "@/components/time";
import { shortId } from "@/lib/ids";
import { hrefOf, readOneOf, readText } from "@/lib/search-params";
import { getServer } from "@/lib/server";
import { requireUser } from "@/lib/session";
import { checkRefundAction } from "./actions";
import { DecideRefund } from "./decide-refund";

export const metadata: Metadata = { title: "Refunds · Fairback" };

const PATH = "/refunds";
const tabs = ["approval", "unclear", "decided"] as const;
const empty = {
  approval: {
    title: "No request needs approval",
    text: "Refund requests that the agent can’t decide will wait here for you.",
  },
  unclear: {
    title: "No unclear refunds",
    text: "A refund waits here if Stripe gives no clear answer. Nothing more is sent until you decide.",
  },
  decided: {
    title: "No decided requests yet",
    text: "Requests show up here after the agent or a person has decided.",
  },
};

export default async function RefundsPage({
  searchParams,
}: PageProps<"/refunds">) {
  await requireUser();
  const { core } = await getServer();
  const query = await searchParams;
  const unclear = await listRefundsInReview(core);
  // Until the agent exists, only this tab can have something to do.
  const tab = readOneOf(query.tab, tabs) ?? "unclear";

  const open = unclear.find(({ id }) => id === readText(query.refund));
  const shown = open ?? unclear[0];
  const top = (
    <>
      <PageHeader title="Refunds">
        {unclear.length === 0
          ? "No refund needs you right now."
          : unclear.length === 1
            ? "1 refund is unclear. Nothing more is sent until you decide."
            : `${unclear.length} refunds are unclear. Nothing more is sent until you decide.`}
      </PageHeader>
      <FilterLinks
        label="Kind"
        links={[
          { name: "Needs approval", tab: "approval" as const, count: 0 },
          { name: "Unclear", tab: "unclear" as const, count: unclear.length },
          { name: "Decided", tab: "decided" as const, count: 0 },
        ].map(({ name, tab: to, count }) => ({
          name,
          count,
          href: hrefOf(PATH, { tab: to }),
          isActive: tab === to,
        }))}
      />
    </>
  );

  if (tab === "unclear" && shown) {
    return (
      <ListAndDetail
        isDetailOpen={open !== undefined}
        top={top}
        list={
          <ListBox>
            <UnclearTable refunds={unclear} shownId={shown.id} />
            <UnclearLines refunds={unclear} />
          </ListBox>
        }
        detail={<UnclearRefund key={shown.id} refund={shown} />}
      />
    );
  }
  return (
    <>
      {top}
      <ListEmpty title={empty[tab].title}>{empty[tab].text}</ListEmpty>
    </>
  );
}

const RowLink = ({ id }: { id: string }) => (
  <Link
    href={hrefOf(PATH, { tab: "unclear", refund: id })}
    title={id}
    className="rounded-sm font-mono text-[13px] after:absolute after:inset-0"
  >
    {shortId(id)}
  </Link>
);

const UnclearTable = ({
  refunds,
  shownId,
}: {
  refunds: RefundInReview[];
  shownId: string;
}) => (
  <Table className="max-md:hidden">
    <TableHeader>
      <TableRow>
        <TableHead>Refund</TableHead>
        <TableHead>Payment</TableHead>
        <TableHead>Status</TableHead>
        <TableHead className="text-right">Amount</TableHead>
        <TableHead className="text-right">Waiting</TableHead>
      </TableRow>
    </TableHeader>
    <TableBody>
      {refunds.map((refund) => (
        <TableRow
          key={refund.id}
          className="relative"
          data-state={refund.id === shownId ? "selected" : undefined}
        >
          <TableCell>
            <RowLink id={refund.id} />
          </TableCell>
          <TableCell>
            <Mono>{shortId(refund.paymentId)}</Mono>
          </TableCell>
          <TableCell>
            <StatusBadge refund={refund.status} />
          </TableCell>
          <TableCell className="text-right">
            <Mono>{formatDollars(refund.amount)}</Mono>
          </TableCell>
          <TableCell className="text-right">
            <Mono>
              <Time value={refund.updatedAt} format="waiting" />
            </Mono>
          </TableCell>
        </TableRow>
      ))}
    </TableBody>
  </Table>
);

const UnclearLines = ({ refunds }: { refunds: RefundInReview[] }) => (
  <PhoneRows>
    {refunds.map((refund) => (
      <PhoneRow
        key={refund.id}
        title={<RowLink id={refund.id} />}
        detail={
          <>
            {shortId(refund.paymentId)} · waiting{" "}
            <Time value={refund.updatedAt} format="waiting" />
          </>
        }
        value={<Mono>{formatDollars(refund.amount)}</Mono>}
        status={<StatusBadge refund={refund.status} />}
      />
    ))}
  </PhoneRows>
);

const UnclearRefund = ({ refund }: { refund: RefundInReview }) => (
  <>
    <Card>
      <CardHeader>
        <CardTitle title={refund.id}>
          Refund{" "}
          <span className="font-mono text-[13px]">{shortId(refund.id)}</span>
        </CardTitle>
        <CardDescription className="break-words">
          {[refund.customerId, refund.orderId]
            .filter((part) => part !== null)
            .map((part) => `${part} · `)}
          created <Time value={refund.createdAt} format="long" />
        </CardDescription>
        <CardAction>
          <StatusBadge refund={refund.status} />
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <Alert variant="warning" role="status">
          <AlertTitle>Stripe gave no clear answer</AlertTitle>
          <AlertDescription className="text-[13px]">
            We stopped trying, so the customer isn’t refunded twice.
          </AlertDescription>
        </Alert>
        <dl className="flex flex-col gap-2.5">
          <Fact label="Amount">
            <Mono>{formatDollars(refund.amount)}</Mono>
          </Fact>
          <Fact label="Reason">{refund.reason}</Fact>
          <Fact label="Payment">
            <PaymentLink id={refund.paymentId} />
          </Fact>
          <Fact label="Stripe payment">
            <span className="font-mono text-[13px] break-all">
              {refund.providerPaymentId}
            </span>
          </Fact>
          <Fact label="Unclear since">
            <Time value={refund.updatedAt} format="long" />
          </Fact>
        </dl>
        <div className="flex flex-wrap items-center gap-2">
          <ActionButton
            size="sm"
            action={checkRefundAction.bind(null, { id: refund.id })}
          >
            Check Stripe again
          </ActionButton>
          <span className="text-xs text-muted-foreground">
            Looks for this refund. Sends nothing.
          </span>
        </div>
      </CardContent>
    </Card>
    <DecideRefund id={refund.id} />
  </>
);
