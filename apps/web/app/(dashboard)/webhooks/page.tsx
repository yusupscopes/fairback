import {
  countFailedWebhooks,
  FairbackError,
  getWebhook,
  listWebhooksPage,
} from "@workspace/core";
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
  CardFooter,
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
import { Pager } from "@/components/pager";
import { RefreshWhile } from "@/components/refresh-while";
import { StatusBadge } from "@/components/status-badge";
import { Time } from "@/components/time";
import { shortStripeId } from "@/lib/ids";
import { hrefOf, readNumber, readOneOf } from "@/lib/search-params";
import { getServer } from "@/lib/server";
import { requireUser } from "@/lib/session";
import { processWebhookAgainAction } from "./actions";

export const metadata: Metadata = { title: "Webhooks · Fairback" };

const PATH = "/webhooks";
const statuses = ["received", "processed", "ignored", "failed"] as const;
const capitalize = (word: string) =>
  word.charAt(0).toUpperCase() + word.slice(1);

export default async function WebhooksPage({
  searchParams,
}: PageProps<"/webhooks">) {
  await requireUser();
  const { core } = await getServer();
  const query = await searchParams;
  const status = readOneOf(query.status, statuses);
  const olderThan = readNumber(query.older);
  const newerThan = readNumber(query.newer);

  const [{ rows, newer, older }, failed] = await Promise.all([
    listWebhooksPage(core, { status, olderThan, newerThan }),
    countFailedWebhooks(core),
  ]);
  const picked = readNumber(query.event);
  const open = picked && (await findWebhook(picked));
  const first = rows[0];
  const shown = open || (first && (await getWebhook(core, first.id)));
  const pageLink = (side: "newer" | "older", id: number | null) =>
    id === null ? null : hrefOf(PATH, { status, [side]: id });

  const top = (
    <>
      <PageHeader title="Webhooks">
        {failed === 0
          ? "Every event from Stripe is handled, or on its way."
          : failed === 1
            ? "1 event from Stripe failed and needs you to process it again."
            : `${failed} events from Stripe failed and need you to process them again.`}
      </PageHeader>
      <FilterLinks
        label="Status"
        links={[
          { name: "All", href: PATH, isActive: status === undefined },
          ...statuses.map((name) => ({
            name: capitalize(name),
            href: hrefOf(PATH, { status: name }),
            isActive: status === name,
          })),
        ]}
      />
    </>
  );

  if (rows.length > 0 && shown) {
    return (
      <ListAndDetail
        isDetailOpen={Boolean(open)}
        top={top}
        list={
          <>
            <WebhookList
              events={rows}
              shownId={shown.id}
              hrefTo={(event) =>
                hrefOf(PATH, {
                  status,
                  older: olderThan,
                  newer: newerThan,
                  event,
                })
              }
            />
            <Pager
              newer={pageLink("newer", newer)}
              older={pageLink("older", older)}
            />
          </>
        }
        detail={<WebhookDetail event={shown} />}
      />
    );
  }
  return (
    <>
      {top}
      {status ? (
        <ListEmpty title={`No ${status} events`}>
          Choose “All” to see the other events.
        </ListEmpty>
      ) : (
        <ListEmpty title="No events yet">
          Stripe sends one each time a payment or a refund changes.
        </ListEmpty>
      )}
    </>
  );
}

/** Nothing if there is no such event, because the ID comes from the URL. */
async function findWebhook(id: number) {
  const { core } = await getServer();
  try {
    return await getWebhook(core, id);
  } catch (error) {
    if (error instanceof FairbackError) return undefined;
    throw error;
  }
}

type Webhooks = Awaited<ReturnType<typeof listWebhooksPage>>["rows"];
type Webhook = Awaited<ReturnType<typeof getWebhook>>;

function WebhookList({
  events,
  shownId,
  hrefTo,
}: {
  events: Webhooks;
  shownId: number;
  hrefTo: (id: number) => string;
}) {
  const rowLink = ({ id, dedupeKey }: Webhooks[number]) => (
    <Link
      href={hrefTo(id)}
      scroll={false}
      title={dedupeKey}
      className="rounded-sm font-mono text-[13px] after:absolute after:inset-0"
    >
      {shortStripeId(dedupeKey)}
    </Link>
  );
  return (
    <ListBox>
      <Table className="max-md:hidden">
        <TableHeader>
          <TableRow>
            <TableHead>Event</TableHead>
            <TableHead>Type</TableHead>
            <TableHead>Status</TableHead>
            <TableHead className="text-right">Received</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {events.map((event) => (
            <TableRow
              key={event.id}
              className="relative"
              data-state={event.id === shownId ? "selected" : undefined}
            >
              <TableCell>{rowLink(event)}</TableCell>
              <TableCell className="max-w-60 truncate" title={event.eventType}>
                <Mono>{event.eventType}</Mono>
              </TableCell>
              <TableCell>
                <StatusBadge webhook={event.status} />
              </TableCell>
              <TableCell className="text-right text-[13px]">
                <Time value={event.receivedAt} format="short" />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <PhoneRows>
        {events.map((event) => (
          <PhoneRow
            key={event.id}
            title={rowLink(event)}
            detail={event.eventType}
            value={
              <Time
                value={event.receivedAt}
                format="short"
                className="text-[13px]"
              />
            }
            status={<StatusBadge webhook={event.status} />}
          />
        ))}
      </PhoneRows>
    </ListBox>
  );
}

const WebhookDetail = ({ event }: { event: Webhook }) => (
  <Card>
    <RefreshWhile isWaiting={event.status === "received"} />
    <CardHeader>
      <CardTitle title={event.dedupeKey}>
        Event{" "}
        <span className="font-mono text-[13px]">
          {shortStripeId(event.dedupeKey)}
        </span>
      </CardTitle>
      <CardDescription>{event.eventType}</CardDescription>
      <CardAction>
        <StatusBadge webhook={event.status} />
      </CardAction>
    </CardHeader>
    <CardContent className="flex flex-col gap-4">
      {event.error !== null && (
        <Alert
          variant={event.status === "failed" ? "destructive" : "warning"}
          role="status"
        >
          <AlertTitle>
            {event.status === "failed" ? "Processing failed" : "Not done yet"}{" "}
            after {event.tries} {event.tries === 1 ? "try" : "tries"}
          </AlertTitle>
          <AlertDescription className="text-[13px]">
            {event.error}
          </AlertDescription>
        </Alert>
      )}
      <dl className="flex flex-col gap-2.5">
        <Fact label="Payment">
          {event.paymentId ? (
            <PaymentLink id={event.paymentId} />
          ) : event.isRead ? (
            "Not one of ours"
          ) : (
            "Not used by Fairback"
          )}
        </Fact>
        <Fact label="Received">
          <Time value={event.receivedAt} format="long" />
        </Fact>
        <Fact label="Last try">
          {event.lastTryAt ? (
            <Time value={event.lastTryAt} format="long" />
          ) : (
            "–"
          )}
        </Fact>
      </dl>
      <div className="flex flex-col gap-2">
        <h2 className="text-xs font-medium" id="payload">
          Payload
        </h2>
        <section
          aria-labelledby="payload"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: it scrolls, so the keyboard has to reach it
          tabIndex={0}
          className="max-h-96 overflow-auto rounded-md bg-muted p-3"
        >
          <pre className="font-mono text-xs/[1.5]">
            {JSON.stringify(event.payload, null, 2)}
          </pre>
        </section>
      </div>
    </CardContent>
    {event.status === "failed" && (
      <CardFooter className="flex-wrap">
        <ActionButton
          size="sm"
          action={processWebhookAgainAction.bind(null, { id: event.id })}
        >
          Process again
        </ActionButton>
        <span className="text-xs text-muted-foreground">
          Safe to repeat. We always ask Stripe first.
        </span>
      </CardFooter>
    )}
  </Card>
);
