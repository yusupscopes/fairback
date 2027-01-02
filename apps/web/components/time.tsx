"use client";

import { useSyncExternalStore } from "react";

type Format =
  | "short"
  | "long"
  | "seconds"
  | "date"
  | "ago"
  | "waiting"
  | "waited";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const formats = {
  short: { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" },
  long: {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  },
  seconds: {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  },
  date: { day: "numeric", month: "short", year: "numeric" },
} satisfies Record<string, Intl.DateTimeFormatOptions>;

const count = (number: number, word: string) =>
  `${number} ${word}${number === 1 || word === "min" ? "" : "s"}`;

function write(date: Date, format: Format, timeZone?: string): string {
  const age = Date.now() - date.getTime();
  if (format === "waiting" || format === "waited") {
    // "waited" is for a sentence, where "min" looks like a slip.
    const minute = format === "waiting" ? "min" : "minute";
    if (age < HOUR) return count(Math.max(1, Math.floor(age / MINUTE)), minute);
    if (age < DAY) return count(Math.floor(age / HOUR), "hour");
    return count(Math.floor(age / DAY), "day");
  }
  if (format === "ago") {
    if (age < MINUTE) return "Just now";
    if (age < HOUR) return `${count(Math.floor(age / MINUTE), "min")} ago`;
    return write(date, "short", timeZone);
  }
  return date.toLocaleString("en-GB", { ...formats[format], timeZone });
}

const never = () => () => {};

/** A time in the reader's own time zone. The server doesn't know that zone, so it writes UTC first. */
export function Time({
  value,
  format,
  className,
}: {
  value: Date;
  format: Format;
  className?: string;
}) {
  const text = useSyncExternalStore(
    never,
    () => write(value, format),
    () => write(value, format, "UTC"),
  );
  return (
    <time
      dateTime={value.toISOString()}
      title={value.toISOString()}
      className={className}
    >
      {text}
    </time>
  );
}
