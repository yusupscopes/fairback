import { cn } from "@workspace/ui/lib/utils";
import Link from "next/link";
import type * as React from "react";
import { shortId } from "@/lib/ids";

export function PageHeader({
  title,
  children,
  action,
}: {
  title: string;
  children: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <header className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        <p className="text-muted-foreground">{children}</p>
      </div>
      {action}
    </header>
  );
}

/** The box around a table or a list. */
export const ListBox = ({ children }: { children: React.ReactNode }) => (
  <div className="overflow-hidden rounded-lg border bg-card">{children}</div>
);

/** One line of facts in a card: what it is on the left, the value on the right. */
export const Fact = ({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) => (
  <div className="flex items-baseline justify-between gap-6">
    <dt className="shrink-0 text-muted-foreground">{label}</dt>
    <dd className="min-w-0 text-right break-words">{children}</dd>
  </div>
);

/** IDs and amounts. */
export const Mono = ({ children }: { children: React.ReactNode }) => (
  <span className="font-mono text-[13px]">{children}</span>
);

export const PaymentLink = ({ id }: { id: string }) => (
  <Link
    href={`/payments/${id}`}
    title={id}
    // On a phone, the part that reacts to a finger is larger than the text.
    className="relative rounded-sm font-mono text-[13px] text-primary underline underline-offset-3 max-md:after:absolute max-md:after:-inset-x-2 max-md:after:-inset-y-3"
  >
    {shortId(id)}
  </Link>
);

/** The rows of a list on a phone, where a table is too wide. */
export const PhoneRows = ({ children }: { children: React.ReactNode }) => (
  <ul className="divide-y md:hidden">{children}</ul>
);

/** Two lines: what it is and its amount or time, then something about it and its status. */
export const PhoneRow = ({
  title,
  detail,
  value,
  status,
}: {
  title: React.ReactNode;
  detail: React.ReactNode;
  value: React.ReactNode;
  status: React.ReactNode;
}) => (
  <li className="relative flex justify-between gap-4 px-4 py-3">
    <div className="flex min-w-0 flex-col gap-1.5">
      {title}
      <span className="truncate text-xs text-muted-foreground">{detail}</span>
    </div>
    <div className="flex shrink-0 flex-col items-end gap-1.5">
      {value}
      {status}
    </div>
  </li>
);

/** A list with details beside it. On a phone, an opened row is a page of its own. */
export function ListAndDetail({
  top,
  list,
  detail,
  isDetailOpen,
}: {
  /** The title and the filters. */
  top: React.ReactNode;
  list: React.ReactNode;
  detail: React.ReactNode;
  /** The person picked a row, instead of just opening the page. */
  isDetailOpen: boolean;
}) {
  const onlyInList = isDetailOpen && "max-md:hidden";
  return (
    <>
      <div className={cn("flex flex-col gap-6", onlyInList)}>{top}</div>
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
        <div className={cn("flex min-w-0 flex-col gap-6", onlyInList)}>
          {list}
        </div>
        <div
          className={cn(
            "flex min-w-0 flex-col gap-4",
            !isDetailOpen && "max-md:hidden",
          )}
        >
          {detail}
        </div>
      </div>
    </>
  );
}
