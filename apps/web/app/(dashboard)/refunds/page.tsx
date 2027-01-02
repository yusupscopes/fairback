import {
  countDecidedRequests,
  countRefundsInReview,
  countRequestsToApprove,
  findRequestDetails,
  listDecidedRequestsPage,
  listRefundsInReview,
  listRequestsToApprove,
  type RequestDetails,
} from "@workspace/core";
import type { Metadata } from "next";
import type * as React from "react";
import { FilterLinks } from "@/components/filter-links";
import { ListEmpty } from "@/components/list-empty";
import { ListAndDetail, ListBox, PageHeader } from "@/components/page";
import { Pager } from "@/components/pager";
import { RefreshWhile } from "@/components/refresh-while";
import { Time } from "@/components/time";
import { hrefOf, readOneOf, readText } from "@/lib/search-params";
import { getServer } from "@/lib/server";
import { requireUser } from "@/lib/session";
import { AgentTrace } from "./agent-trace";
import { RequestCard } from "./request-card";
import {
  DecidedLines,
  DecidedTable,
  RequestLines,
  RequestTable,
} from "./requests";
import { UnclearLines, UnclearRefund, UnclearTable } from "./unclear";

export const metadata: Metadata = { title: "Refunds · Fairback" };

const PATH = "/refunds";
const tabs = ["approval", "unclear", "decided"] as const;
type Tab = (typeof tabs)[number];
const empty: Record<Tab, { title: string; text: string }> = {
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
  const requestId = readText(query.request);
  // The lists stop at 100, so the numbers are counted on their own.
  const [waiting, waitingCount, unclear, unclearCount, decidedCount, opened] =
    await Promise.all([
      listRequestsToApprove(core),
      countRequestsToApprove(core),
      listRefundsInReview(core),
      countRefundsInReview(core),
      countDecidedRequests(core),
      requestId ? findRequestDetails(core, requestId) : undefined,
    ]);
  // A link to a request also works after someone has decided it.
  const tab: Tab = opened
    ? opened.request.decidedAt
      ? "decided"
      : "approval"
    : (readOneOf(query.tab, tabs) ?? "approval");

  const top = (text: React.ReactNode) => (
    <>
      <PageHeader title="Refunds">{text}</PageHeader>
      <FilterLinks
        label="Kind"
        links={[
          { name: "Needs approval", to: tabs[0], count: waitingCount },
          { name: "Unclear", to: tabs[1], count: unclearCount },
          { name: "Decided", to: tabs[2], count: decidedCount },
        ].map(({ name, to, count }) => ({
          name,
          count,
          href: hrefOf(PATH, { tab: to === "approval" ? null : to }),
          isActive: tab === to,
        }))}
      />
    </>
  );
  const nothing = (
    <ListEmpty title={empty[tab].title}>{empty[tab].text}</ListEmpty>
  );
  const onlyTop = (text: React.ReactNode) => (
    <>
      {top(text)}
      {nothing}
    </>
  );

  if (tab === "unclear") {
    const text =
      unclear.length === 0
        ? "No refund is unclear right now."
        : `${unclearCount === 1 ? "1 refund is" : `${unclearCount} refunds are`} unclear. Nothing more is sent until you decide.`;
    const open = unclear.find(({ id }) => id === readText(query.refund));
    const shown = open ?? unclear[0];
    if (!shown) return onlyTop(text);
    return (
      <ListAndDetail
        isDetailOpen={open !== undefined}
        top={top(text)}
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

  if (tab === "decided") {
    const text = "Requests decided by you or the agent, newest first.";
    if (opened) {
      return (
        <>
          <div className="flex flex-col gap-6 max-md:hidden">{top(text)}</div>
          <div className="grid items-start gap-4 lg:grid-cols-2 lg:gap-6">
            <Request details={opened} />
          </div>
        </>
      );
    }
    const { rows, newer, older } = await listDecidedRequestsPage(core, {
      olderThan: readText(query.older),
      newerThan: readText(query.newer),
    });
    const linkTo = (fields: { newer?: string; older?: string }) =>
      hrefOf(PATH, { tab, ...fields });
    return (
      <>
        {top(text)}
        {rows.length === 0 ? (
          nothing
        ) : (
          <ListBox>
            <DecidedTable requests={rows} />
            <DecidedLines requests={rows} />
          </ListBox>
        )}
        <Pager
          newer={newer && linkTo({ newer })}
          older={older && linkTo({ older })}
        />
      </>
    );
  }

  const [oldest] = waiting;
  const text = oldest ? (
    <>
      {waitingCount === 1
        ? "1 request is waiting for a decision."
        : `${waitingCount} requests are waiting for a decision.`}
      <span className="max-md:hidden">
        {waitingCount === 1 ? " It" : " The oldest"} has waited{" "}
        <Time value={oldest.createdAt} format="waited" />.
      </span>
    </>
  ) : (
    "No request is waiting for a decision."
  );
  const shown =
    opened ?? (oldest && (await findRequestDetails(core, oldest.id)));
  if (!shown) return onlyTop(text);
  return (
    <ListAndDetail
      isDetailOpen={opened !== undefined}
      top={top(text)}
      list={
        waiting.length === 0 ? (
          nothing
        ) : (
          <ListBox>
            <RequestTable requests={waiting} shownId={shown.request.id} />
            <RequestLines requests={waiting} />
          </ListBox>
        )
      }
      detail={<Request details={shown} />}
    />
  );
}

/** One request: what to decide, and how the agent got there. */
const Request = ({ details }: { details: RequestDetails }) => {
  const { request, refund, steps } = details;
  return (
    <>
      <RequestCard key={request.id} details={details} />
      <AgentTrace request={request} steps={steps} />
      <RefreshWhile
        isWaiting={
          request.status === "queued" ||
          request.status === "running" ||
          refund?.status === "pending" ||
          refund?.status === "processing"
        }
      />
    </>
  );
};
