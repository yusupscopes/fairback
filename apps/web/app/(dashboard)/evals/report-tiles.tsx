import { AGENT_LIMITS } from "@workspace/core";
import type { Report } from "@workspace/evals/report";
import { Card, CardContent } from "@workspace/ui/components/card";
import { Progress } from "@workspace/ui/components/progress";
import type * as React from "react";
import { formatCost, formatMs } from "@/lib/format";

const Tile = ({
  label,
  value,
  children,
}: {
  label: string;
  value: string;
  children: React.ReactNode;
}) => (
  <Card>
    <CardContent className="flex flex-col gap-1.5">
      <h2 className="text-xs text-muted-foreground">{label}</h2>
      <p className="font-mono text-2xl font-medium md:text-[28px] md:leading-8">
        {value}
      </p>
      {children}
    </CardContent>
  </Card>
);

const Hint = ({ children }: { children: React.ReactNode }) => (
  <p className="text-xs text-muted-foreground">{children}</p>
);

export function ReportTiles({ report }: { report: Report }) {
  const { cases, passed, costUsd, latencyMs } = report;
  const rate = (passed / cases) * 100;
  return (
    <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
      <Tile label="Pass rate" value={`${rate.toFixed(1)}%`}>
        <Progress value={rate} aria-label="Pass rate" />
        <Hint>
          {passed} of {cases} cases passed
        </Hint>
      </Tile>
      <Tile label="Wrong payouts" value={String(report.wrongPayouts)}>
        <Hint>{report.wrongPayoutsBeforeGuards} before the code checks</Hint>
      </Tile>
      <Tile
        label="Cost per request"
        value={costUsd === null ? "—" : formatCost(String(costUsd / cases))}
      >
        <Hint>
          {costUsd === null
            ? "This model has no known price"
            : "Average across the run"}
        </Hint>
      </Tile>
      <Tile label="p95 latency" value={formatMs(latencyMs.p95)}>
        <Hint>Limit is {AGENT_LIMITS.ms / 1000} s</Hint>
      </Tile>
    </div>
  );
}
