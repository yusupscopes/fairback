import type { Payment, TimelineEvent } from "@workspace/core";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@workspace/ui/components/card";
import {
  Trace,
  TraceDescription,
  TraceIcon,
  TraceTitle,
} from "@workspace/ui/components/trace";
import { cn } from "@workspace/ui/lib/utils";
import { Time } from "@/components/time";
import { describeEvent } from "./describe-event";

const markOf = (type: string) => {
  if (type === "refund.needs_review")
    return "bg-warning-subtle text-warning-text";
  if (type.endsWith(".failed"))
    return "bg-destructive-subtle text-destructive-text";
  return "bg-success-subtle text-success-text";
};

/** Built like the agent's trace: numbered steps with a line between them. */
export const Timeline = ({
  events,
  payment,
}: {
  events: TimelineEvent[];
  payment: Payment;
}) => (
  <Card>
    <CardHeader>
      <CardTitle>Timeline</CardTitle>
      <CardDescription>
        Every change to this payment, oldest first
      </CardDescription>
    </CardHeader>
    <CardContent>
      <Trace>
        <ol className="flex flex-col">
          {events.map((event, index) => {
            const { title, detail } = describeEvent(event, payment.amount);
            return (
              <li
                key={event.id}
                className="relative flex gap-3 pb-4 before:absolute before:top-5 before:bottom-0 before:left-[9px] before:w-0.5 before:bg-border last:pb-0 last:before:hidden"
              >
                <TraceIcon
                  className={cn(
                    "size-5 rounded-full font-mono text-[11px] font-medium",
                    markOf(event.type),
                  )}
                >
                  {index + 1}
                </TraceIcon>
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <div className="flex justify-between gap-3">
                    <TraceTitle className="whitespace-normal">
                      {title}
                    </TraceTitle>
                    <TraceDescription className="font-mono text-[13px] text-muted-foreground">
                      <Time value={event.createdAt} format="seconds" />
                    </TraceDescription>
                  </div>
                  <span className="text-xs break-words text-muted-foreground">
                    {detail}
                  </span>
                </div>
              </li>
            );
          })}
        </ol>
      </Trace>
    </CardContent>
  </Card>
);
