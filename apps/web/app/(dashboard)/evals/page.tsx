import { latestReport } from "@workspace/evals/latest";
import type { Metadata } from "next";
import { ListEmpty } from "@/components/list-empty";
import { PageHeader } from "@/components/page";
import { Time } from "@/components/time";
import { requireUser } from "@/lib/session";
import { Failures } from "./failures";
import { ReportTiles } from "./report-tiles";

export const metadata: Metadata = { title: "Evals · Fairback" };

const Command = () => (
  <code className="rounded-sm bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
    pnpm eval
  </code>
);

/** The last report. It comes from a file in the repo, so a new one shows after the next deploy. */
export default async function EvalsPage() {
  await requireUser();
  const report = latestReport;
  if (!report)
    return (
      <>
        <PageHeader title="Evals">
          How well the refund agent decides, on cases with a known answer.
        </PageHeader>
        <ListEmpty title="No report yet">
          Run <Command /> to score the agent. Its report shows here.
        </ListEmpty>
      </>
    );
  return (
    <>
      <PageHeader title="Evals">
        {report.model} · {report.cases} cases · finished{" "}
        <Time value={new Date(report.finishedAt)} format="long" />
      </PageHeader>
      <ReportTiles report={report} />
      <Failures failures={report.failures} />
      <p className="text-muted-foreground">
        To run them again, use <Command />
      </p>
    </>
  );
}
