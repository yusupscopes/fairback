import {
  FairbackError,
  getPayment,
  getPaymentHistory,
  type Payment,
  type PaymentRefund,
} from "@workspace/core";
import { formatDollars } from "@workspace/core/money";
import {
  Card,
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
import { ArrowLeftIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Fact, ListBox, Mono, PhoneRow, PhoneRows } from "@/components/page";
import { RefreshWhile } from "@/components/refresh-while";
import { StatusBadge } from "@/components/status-badge";
import { Time } from "@/components/time";
import { shortId } from "@/lib/ids";
import { readText } from "@/lib/search-params";
import { getServer } from "@/lib/server";
import { requireUser } from "@/lib/session";
import { RefundDialog } from "./refund-dialog";
import { Timeline } from "./timeline";
import { nameOf } from "./who";

export const metadata: Metadata = { title: "Payment · Fairback" };

export default async function PaymentPage({
  params,
}: PageProps<"/payments/[id]">) {
  await requireUser();
  const { core } = await getServer();
  // The ID comes from the URL, so it can hold anything.
  const id = readText((await params).id);
  if (!id) notFound();
  const payment = await getPayment(core, id).catch((error) => {
    if (error instanceof FairbackError && error.code === "not_found") {
      notFound();
    }
    throw error;
  });
  const { refunds, events } = await getPaymentHistory(core, payment.id);
  const isPaid = payment.status === "succeeded";
  const left = payment.amount - payment.amountRefundReserved;
  const isSending = refunds.some(
    ({ status }) => status === "pending" || status === "processing",
  );

  const refundButton = (
    // A new dialog after each refund, so it starts at what is left now.
    <RefundDialog key={left} paymentId={payment.id} left={left} />
  );

  return (
    <>
      <RefreshWhile isWaiting={isSending || payment.status === "created"} />
      <header className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 flex-col gap-1.5">
          <Link
            href="/payments"
            className="inline-flex items-center gap-1.5 self-start rounded-sm text-primary max-md:hidden"
          >
            <ArrowLeftIcon
              className="size-4"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            Payments
          </Link>
          <div className="flex items-center gap-3 max-sm:justify-between">
            <h1
              className="font-mono text-xl font-medium md:text-[22px]"
              title={payment.id}
            >
              {shortId(payment.id)}
            </h1>
            <StatusBadge payment={payment.status} />
          </div>
          <p className="break-words text-muted-foreground max-md:hidden">
            {[payment.customerId, payment.orderId]
              .filter((part) => part !== null)
              .map((part) => `${part} · `)}
            created <Time value={payment.createdAt} format="long" />
          </p>
        </div>
        {isPaid && <div className="max-md:hidden">{refundButton}</div>}
      </header>

      <PhoneSummary payment={payment} left={left} />
      {isPaid && <div className="md:hidden">{refundButton}</div>}

      {/* Under each other, the timeline comes before the details. */}
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-6 max-lg:contents">
          <Tiles payment={payment} left={left} refunds={refunds} />
          <div className="flex min-w-0 flex-col gap-6 max-lg:order-last">
            <Details payment={payment} />
            {refunds.length > 0 && <Refunds refunds={refunds} />}
          </div>
        </div>
        <Timeline events={events} payment={payment} />
      </div>
    </>
  );
}

const PhoneSummary = ({
  payment,
  left,
}: {
  payment: Payment;
  left: number;
}) => (
  <Card className="md:hidden">
    <CardContent>
      <dl className="flex flex-col gap-2">
        {payment.status === "succeeded" ? (
          <>
            <Fact label="Paid">
              <Mono>{formatDollars(payment.amount)}</Mono>
            </Fact>
            <Fact label="Refunded">
              <Mono>{formatDollars(payment.amountRefunded)}</Mono>
            </Fact>
            <Fact label="Left to refund">
              <Mono>{formatDollars(left)}</Mono>
            </Fact>
          </>
        ) : (
          <Fact label="Amount">
            <Mono>{formatDollars(payment.amount)}</Mono>
          </Fact>
        )}
        <Fact label="Order">
          <Id value={payment.orderId} />
        </Fact>
        <Fact label="Customer">
          <Id value={payment.customerId} />
        </Fact>
        <Fact label="Created">
          <Time value={payment.createdAt} format="long" />
        </Fact>
      </dl>
    </CardContent>
  </Card>
);

const Tile = ({
  label,
  amount,
  hint,
}: {
  label: string;
  amount: number;
  hint: string;
}) => (
  <Card className="gap-1">
    <CardContent className="flex flex-col gap-1">
      <h2 className="text-xs text-muted-foreground">{label}</h2>
      <p className="font-mono text-[28px]/8 font-medium tabular-nums">
        {formatDollars(amount)}
      </p>
      <p className="text-xs text-muted-foreground">{hint}</p>
    </CardContent>
  </Card>
);

function Tiles({
  payment,
  left,
  refunds,
}: {
  payment: Payment;
  left: number;
  refunds: PaymentRefund[];
}) {
  if (payment.status !== "succeeded") {
    return (
      <div className="max-md:hidden">
        <Tile label="Amount" amount={payment.amount} hint="USD, not paid" />
      </div>
    );
  }
  const finished = refunds.filter(({ status }) => status === "succeeded");
  const reserved = payment.amountRefundReserved - payment.amountRefunded;
  return (
    <div className="grid grid-cols-3 gap-4 max-md:hidden">
      <Tile label="Paid" amount={payment.amount} hint="USD" />
      <Tile
        label="Refunded"
        amount={payment.amountRefunded}
        hint={
          reserved > 0
            ? `${formatDollars(reserved)} not confirmed yet`
            : `${finished.length} ${finished.length === 1 ? "refund" : "refunds"}`
        }
      />
      <Tile
        label="Left to refund"
        amount={left}
        hint="Limit for the next refund"
      />
    </div>
  );
}

const Details = ({ payment }: { payment: Payment }) => (
  <Card>
    <CardHeader>
      <CardTitle>Details</CardTitle>
      <CardDescription>IDs you can look up in Stripe</CardDescription>
    </CardHeader>
    <CardContent>
      <dl className="flex flex-col gap-2.5">
        <Fact label="Payment">
          <Id value={payment.id} />
        </Fact>
        <Fact label="Order">
          <Id value={payment.orderId} />
        </Fact>
        <Fact label="Customer">
          <Id value={payment.customerId} />
        </Fact>
        <Fact label="Description">{payment.description ?? "–"}</Fact>
        <Fact label="Provider">
          {payment.provider === "stripe" ? "Stripe, test mode" : "Pretend"}
        </Fact>
        <Fact label="Stripe payment">
          <Id value={payment.providerPaymentId} />
        </Fact>
        <Fact label="Checkout session">
          <Id value={payment.providerSessionId} />
        </Fact>
        <Fact label="Paid">
          {payment.succeededAt ? (
            <Time value={payment.succeededAt} format="long" />
          ) : (
            "–"
          )}
        </Fact>
      </dl>
    </CardContent>
  </Card>
);

const Id = ({ value }: { value: string | null }) => (
  <span className="font-mono text-[13px] break-all">{value ?? "–"}</span>
);

const Refunds = ({ refunds }: { refunds: PaymentRefund[] }) => (
  <section className="flex flex-col gap-3">
    <h2 className="text-lg font-semibold">Refunds</h2>
    <ListBox>
      <Table className="max-md:hidden">
        <TableHeader>
          <TableRow>
            <TableHead>Refund</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Created by</TableHead>
            <TableHead>Reason</TableHead>
            <TableHead className="text-right">Amount</TableHead>
            <TableHead className="text-right">Created</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {refunds.map((refund) => (
            <TableRow key={refund.id}>
              <TableCell title={refund.id}>
                <Mono>{shortId(refund.id)}</Mono>
              </TableCell>
              <TableCell>
                <RefundStatus refund={refund} />
              </TableCell>
              <TableCell className="max-w-36 truncate text-[13px]">
                {nameOf(refund.by, refund.createdBy)}
              </TableCell>
              <TableCell
                className="max-w-36 truncate text-[13px]"
                title={refund.reason}
              >
                {refund.reason}
              </TableCell>
              <TableCell className="text-right">
                <Mono>{formatDollars(refund.amount)}</Mono>
              </TableCell>
              <TableCell className="text-right text-[13px]">
                <Time value={refund.createdAt} format="short" />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <PhoneRows>
        {refunds.map((refund) => (
          <PhoneRow
            key={refund.id}
            title={<Mono>{shortId(refund.id)}</Mono>}
            detail={`${nameOf(refund.by, refund.createdBy)} · ${refund.reason}`}
            value={<Mono>{formatDollars(refund.amount)}</Mono>}
            status={<RefundStatus refund={refund} />}
          />
        ))}
      </PhoneRows>
    </ListBox>
  </section>
);

/** An unclear refund waits for a person, so its badge leads to the place to decide. */
const RefundStatus = ({ refund: { id, status } }: { refund: PaymentRefund }) =>
  status === "needs_review" ? (
    <Link
      href={`/refunds?tab=unclear&refund=${id}`}
      className="relative rounded-sm max-md:after:absolute max-md:after:-inset-3"
      title="Decide what to do"
    >
      <StatusBadge refund={status} />
    </Link>
  ) : (
    <StatusBadge refund={status} />
  );
