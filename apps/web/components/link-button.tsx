import { buttonVariants } from "@workspace/ui/components/button";
import Link from "next/link";
import type * as React from "react";

/** Looks like a button, but it goes to a page, so it stays a link for screen readers. */
export const LinkButton = ({
  size,
  ...props
}: React.ComponentProps<typeof Link> & { size?: "default" | "sm" }) => (
  <Link
    data-slot="button"
    className={buttonVariants({ variant: "outline", size })}
    {...props}
  />
);
