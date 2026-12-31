import {
  countWaitingPayments,
  listPaymentsPage,
  type Payment,
  type PaymentStatus,
} from "@workspace/core";
import { formatDollars } from "@workspace/core/money";
import { Input } from "@workspace/ui/components/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui/components/table";
import { SearchIcon } from "lucide-react";
import type { Metadata } from "next";
import Form from "next/form";
import Link from "next/link";
import { FilterLinks } from "@/components/filter-links";
import { LinkButton } from "@/components/link-button";
import { ListEmpty } from "@/components/list-empty";
import {
  ListBox,
  Mono,
  PageHeader,
  PhoneRow,
  PhoneRows,
} from "@/components/page";
import { Pager } from "@/components/pager";
import { StatusBadge } from "@/components/status-badge";
import { Time } from "@/components/time";
import { shortId } from "@/lib/ids";
import { hrefOf, readOneOf, readText } from "@/lib/search-params";
import { getServer } from "@/lib/server";
import { requireUser } from "@/lib/session";

export const metadata: Metadata = { title: "Payments · Fairback" };

const PATH = "/payments";
const filters = {
  paid: { name: "Paid", statuses: ["succeeded"] },
  waiting: { name: "Waiting", statuses: ["created", "pending"] },
  failed: { name: "Failed", statuses: ["failed"] },
  expired: { name: "Expired", statuses: ["expired"] },
} satisfies Record<string, { name: string; statuses: PaymentStatus[] }>;
const filterNames = Object.keys(filters) as (keyof typeof filters)[];

export default async function PaymentsPage({
  searchParams,
}: PageProps<"/payments">) {
  await requireUser();
  const { core } = await getServer();
  const query = await searchParams;
  const search = readText(query.q);
  const status = readOneOf(query.status, filterNames);

  const [{ rows, newer, older }, waiting] = await Promise.all([
    listPaymentsPage(core, {
      search,
      statuses: status && filters[status].statuses,
      olderThan: readText(query.older),
      newerThan: readText(query.newer),
    }),
    countWaitingPayments(core),
  ]);
  const pageLink = (side: "newer" | "older", id: string | null) =>
    id && hrefOf(PATH, { q: search, status, [side]: id });

  return (
    <>
      <PageHeader title="Payments">
        {waiting === 0
          ? "No payment is waiting for the customer to pay."
          : waiting === 1
            ? "1 payment is waiting for the customer to pay."
            : `${waiting} payments are waiting for the customer to pay.`}
      </PageHeader>

      <div className="flex flex-col gap-4 md:flex-row md:flex-wrap md:gap-3">
        <Form action={PATH} role="search" className="relative md:w-80">
          <SearchIcon
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
            strokeWidth={1.5}
            aria-hidden="true"
          />
          <Input
            // A new search or filter starts with a fresh field.
            key={search}
            type="search"
            name="q"
            aria-label="Search by payment or order ID"
            placeholder="Search by payment or order ID"
            defaultValue={search}
            className="pl-9"
          />
          {status && <input type="hidden" name="status" value={status} />}
        </Form>
        <FilterLinks
          label="Status"
          links={[
            {
              name: "All",
              href: hrefOf(PATH, { q: search }),
              isActive: status === undefined,
            },
            ...filterNames.map((name) => ({
              name: filters[name].name,
              href: hrefOf(PATH, { q: search, status: name }),
              isActive: status === name,
            })),
          ]}
        />
      </div>

      {rows.length > 0 ? (
        <>
          <ListBox>
            <PaymentTable payments={rows} />
            <PaymentLines payments={rows} />
          </ListBox>
          <Pager
            newer={pageLink("newer", newer)}
            older={pageLink("older", older)}
          />
        </>
      ) : search || status ? (
        <ListEmpty
          title="No payment matches"
          action={<LinkButton href={PATH}>Show all payments</LinkButton>}
        >
          Search looks for the start of a payment ID or an order ID.
        </ListEmpty>
      ) : (
        <ListEmpty
          title="No payments yet"
          action={<LinkButton href="/api-keys">Go to API keys</LinkButton>}
        >
          Payments show up here when your backend creates them. It needs an API
          key for that.
        </ListEmpty>
      )}
    </>
  );
}

const RowLink = ({ id }: { id: string }) => (
  <Link
    href={`${PATH}/${id}`}
    title={id}
    // Makes the whole row a link.
    className="rounded-sm font-mono text-[13px] after:absolute after:inset-0"
  >
    {shortId(id)}
  </Link>
);

const PaymentTable = ({ payments }: { payments: Payment[] }) => (
  <Table className="max-md:hidden">
    <TableHeader>
      <TableRow>
        <TableHead>Payment</TableHead>
        <TableHead>Order</TableHead>
        <TableHead>Customer</TableHead>
        <TableHead>Status</TableHead>
        <TableHead className="text-right">Amount</TableHead>
        <TableHead className="text-right">Refunded</TableHead>
        <TableHead className="text-right">Created</TableHead>
      </TableRow>
    </TableHeader>
    <TableBody>
      {payments.map((payment) => (
        <TableRow key={payment.id} className="relative">
          <TableCell>
            <RowLink id={payment.id} />
          </TableCell>
          <CallersId id={payment.orderId} />
          <CallersId id={payment.customerId} />
          <TableCell>
            <StatusBadge payment={payment.status} />
          </TableCell>
          <TableCell className="text-right">
            <Mono>{formatDollars(payment.amount)}</Mono>
          </TableCell>
          <TableCell className="text-right">
            <Mono>
              {payment.amountRefunded > 0
                ? formatDollars(payment.amountRefunded)
                : "–"}
            </Mono>
          </TableCell>
          <TableCell className="text-right text-[13px] text-muted-foreground">
            <Time value={payment.createdAt} format="short" />
          </TableCell>
        </TableRow>
      ))}
    </TableBody>
  </Table>
);

/** Orders and customers have the caller's own IDs, of any length. */
const CallersId = ({ id }: { id: string | null }) => (
  <TableCell className="max-w-44 truncate" title={id ?? undefined}>
    <Mono>{id ?? "–"}</Mono>
  </TableCell>
);

const PaymentLines = ({ payments }: { payments: Payment[] }) => (
  <PhoneRows>
    {payments.map((payment) => (
      <PhoneRow
        key={payment.id}
        title={<RowLink id={payment.id} />}
        detail={payment.orderId ?? "No order"}
        value={<Mono>{formatDollars(payment.amount)}</Mono>}
        status={<StatusBadge payment={payment.status} />}
      />
    ))}
  </PhoneRows>
);
