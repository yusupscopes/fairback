import { cn } from "@workspace/ui/lib/utils";

/** The Fairback icon and name. The colours come from the theme, so it follows dark mode. */
export function Logo({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-2", className)}>
      <svg viewBox="0 0 96 96" className="size-6 shrink-0" aria-hidden="true">
        <rect width="96" height="96" rx="22" className="fill-primary" />
        <path
          className="fill-primary-foreground"
          d="M28 23.8Q28 22 29.8 22L68.2 22Q70 22 70 23.8L70 33.7Q70 35.5 68.2 35.5L43.3 35.5Q41.5 35.5 41.5 37.3L41.5 39.4Q41.5 41.2 40.23 42.47L35.07 47.63Q33.8 48.9 35.07 50.17L40.23 55.33Q41.5 56.6 41.5 58.4L41.5 73.2Q41.5 75 39.7 75L29.8 75Q28 75 28 73.2ZM70 43.95Q70 42.15 68.2 42.15L48.8 42.15Q47 42.15 45.73 43.42L41.52 47.63Q40.25 48.9 41.52 50.17L45.73 54.38Q47 55.65 48.8 55.65L68.2 55.65Q70 55.65 70 53.85Z"
        />
      </svg>
      <span className="text-base font-semibold">Fairback</span>
    </span>
  );
}
