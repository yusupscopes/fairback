import { Button } from "@workspace/ui/components/button";
import { LinkButton } from "@/components/link-button";

const PageButton = ({ href, name }: { href: string | null; name: string }) =>
  href === null ? (
    <Button variant="outline" size="sm" disabled>
      {name}
    </Button>
  ) : (
    <LinkButton href={href} size="sm">
      {name}
    </LinkButton>
  );

export function Pager({
  newer,
  older,
}: {
  newer: string | null;
  older: string | null;
}) {
  if (newer === null && older === null) return null;
  return (
    <div className="flex items-center justify-between gap-4">
      <p className="text-muted-foreground">Newest first, 10 per page</p>
      <nav aria-label="Pages" className="flex gap-2">
        <PageButton href={newer} name="Newer" />
        <PageButton href={older} name="Older" />
      </nav>
    </div>
  );
}
