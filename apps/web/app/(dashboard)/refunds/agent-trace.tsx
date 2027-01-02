import type { RequestDetails } from "@workspace/core";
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
import { Mono } from "@/components/page";
import { formatCost, formatMs } from "@/lib/format";
import { describeStep } from "./describe-step";

const marks = {
  done: "bg-success-subtle text-success-text",
  person: "bg-warning-subtle text-warning-text",
  failed: "bg-destructive-subtle text-destructive-text",
};

/** How the agent got to its proposal. The times of the steps add up to the time in the header. */
export function AgentTrace({
  request,
  steps,
}: Pick<RequestDetails, "request" | "steps">) {
  const ms =
    request.latencyMs ??
    steps.reduce((sum, step) => sum + (step.latencyMs ?? 0), 0);
  const facts = [
    `${steps.length} ${steps.length === 1 ? "step" : "steps"}`,
    ms > 0 && formatMs(ms),
    request.costUsd && formatCost(request.costUsd),
  ].filter(Boolean);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Agent trace</CardTitle>
        <CardDescription title={request.model ?? undefined}>
          {steps.length === 0
            ? "The agent hasn’t done anything yet"
            : facts.join(" · ")}
        </CardDescription>
      </CardHeader>
      {steps.length > 0 && (
        <CardContent>
          <Trace>
            <ol className="flex flex-col">
              {steps.map((step, index) => {
                const { name, result, value, detail, mark } =
                  describeStep(step);
                return (
                  <li
                    key={step.id}
                    className="relative flex gap-3 pb-4 before:absolute before:top-5 before:bottom-0 before:left-[9px] before:w-0.5 before:bg-border last:pb-0 last:before:hidden"
                  >
                    <TraceIcon
                      className={cn(
                        "size-5 rounded-full font-mono text-[11px] font-medium",
                        marks[mark],
                      )}
                    >
                      {index + 1}
                    </TraceIcon>
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <div className="flex justify-between gap-3">
                        <TraceTitle className="break-words whitespace-normal">
                          <code className="rounded-sm bg-muted px-1.5 py-0.5 font-mono text-xs">
                            {name}
                          </code>{" "}
                          {result}
                          {value && " "}
                          {value && <Mono>{value}</Mono>}
                        </TraceTitle>
                        {step.latencyMs !== null && (
                          <TraceDescription className="font-mono text-[13px] text-muted-foreground">
                            {formatMs(step.latencyMs)}
                          </TraceDescription>
                        )}
                      </div>
                      {detail && (
                        <span className="text-xs break-words text-muted-foreground">
                          {detail}
                        </span>
                      )}
                    </div>
                  </li>
                );
              })}
            </ol>
          </Trace>
        </CardContent>
      )}
    </Card>
  );
}
