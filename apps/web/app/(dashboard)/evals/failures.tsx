import { formatDollars } from "@workspace/core/money";
import { groupNames } from "@workspace/evals/groups";
import type { Outcome, Report } from "@workspace/evals/report";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui/components/table";
import { ListBox, Mono } from "@/components/page";
import { StatusBadge } from "@/components/status-badge";

type Failure = Report["failures"][number];

/** With the amount, because a case can fail on the amount alone. */
const Decision = ({ outcome }: { outcome: Outcome }) => (
  <span className="inline-flex items-center gap-2">
    <StatusBadge decision={outcome.decision} />
    {outcome.decision === "approve" && (
      <Mono>{formatDollars(outcome.amount)}</Mono>
    )}
  </span>
);

const Reason = ({
  failure: { reason, guardReasons, proposed },
}: FailureProps) => (
  <>
    {reason}
    {guardReasons.length > 0 && proposed?.decision !== "escalate" && (
      <span className="block text-xs text-muted-foreground">
        The code checks asked for a person: {guardReasons.join(". ")}
      </span>
    )}
  </>
);
type FailureProps = { failure: Failure };

/** The cases where the decision or the amount was wrong. */
export const Failures = ({ failures }: { failures: Failure[] }) => (
  <section className="flex flex-col gap-4">
    <h2 className="text-lg font-semibold">Failing cases</h2>
    {failures.length === 0 ? (
      <p className="text-muted-foreground">None. Every case passed.</p>
    ) : (
      <ListBox>
        <Table className="max-md:hidden">
          <TableHeader>
            <TableRow>
              <TableHead>Case</TableHead>
              <TableHead>Group</TableHead>
              <TableHead>Expected</TableHead>
              <TableHead>Got</TableHead>
              <TableHead>Reason</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {failures.map((failure) => (
              <TableRow key={failure.id}>
                <TableCell>
                  <Mono>{failure.id}</Mono>
                </TableCell>
                <TableCell>{groupNames[failure.group]}</TableCell>
                <TableCell>
                  <Decision outcome={failure.expected} />
                </TableCell>
                <TableCell>
                  <Decision outcome={failure.got} />
                </TableCell>
                <TableCell className="min-w-72 whitespace-normal">
                  <Reason failure={failure} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <ul className="divide-y md:hidden">
          {failures.map((failure) => (
            <li key={failure.id} className="flex flex-col gap-2 px-4 py-3">
              <div className="flex items-baseline justify-between gap-4">
                <Mono>{failure.id}</Mono>
                <span className="text-xs text-muted-foreground">
                  {groupNames[failure.group]}
                </span>
              </div>
              <dl className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-1.5">
                <dt className="text-xs text-muted-foreground">Expected</dt>
                <dd>
                  <Decision outcome={failure.expected} />
                </dd>
                <dt className="text-xs text-muted-foreground">Got</dt>
                <dd>
                  <Decision outcome={failure.got} />
                </dd>
              </dl>
              <p>
                <Reason failure={failure} />
              </p>
            </li>
          ))}
        </ul>
      </ListBox>
    )}
  </section>
);
