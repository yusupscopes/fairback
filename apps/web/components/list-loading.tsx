import { Skeleton } from "@workspace/ui/components/skeleton";

const rows = Array.from({ length: 10 }, (_, index) => `row-${index}`);

/** The shape of a page with a list, while the server reads it. */
export function ListLoading({ title }: { title: string }) {
  return (
    <div className="flex flex-col gap-6" aria-busy="true">
      <span className="sr-only">Loading</span>
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        <Skeleton className="h-5 w-72 max-w-full" />
      </div>
      <div className="overflow-hidden rounded-lg border bg-card">
        <div className="h-9 border-b bg-muted" />
        {rows.map((row) => (
          <div
            key={row}
            className="flex h-[39px] items-center gap-6 border-b px-3 last:border-0"
          >
            <Skeleton className="h-3.5 w-28" />
            <Skeleton className="h-3.5 w-20 max-sm:hidden" />
            <Skeleton className="ml-auto h-3.5 w-16" />
          </div>
        ))}
      </div>
    </div>
  );
}
