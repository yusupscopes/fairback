import { cn } from "@workspace/ui/lib/utils";
import Link from "next/link";

/** Looks like tabs. These are links, because each choice is in the URL, so Back and sharing work. */
export function FilterLinks({
  label,
  links,
}: {
  label: string;
  links: { name: string; href: string; isActive: boolean; count?: number }[];
}) {
  return (
    <nav
      aria-label={label}
      className="flex max-w-full self-start overflow-x-auto rounded-lg bg-muted p-[3px]"
    >
      {links.map(({ name, href, isActive, count }) => (
        <Link
          key={name}
          href={href}
          aria-current={isActive ? "page" : undefined}
          className={cn(
            "flex h-11 shrink-0 items-center gap-1.5 rounded-md px-3 text-[13px] font-medium text-muted-foreground transition-colors -outline-offset-2! hover:text-foreground md:h-[30px]",
            isActive && "bg-card text-foreground shadow-sm",
          )}
        >
          {name}
          {count !== undefined && (
            <span className="font-mono text-xs text-muted-foreground">
              {count}
            </span>
          )}
        </Link>
      ))}
    </nav>
  );
}
