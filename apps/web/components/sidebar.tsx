"use client";

import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
  SheetTrigger,
} from "@workspace/ui/components/sheet";
import { cn } from "@workspace/ui/lib/utils";
import {
  ArrowLeftIcon,
  ChartColumnIcon,
  CreditCardIcon,
  InboxIcon,
  KeyIcon,
  MenuIcon,
  WebhookIcon,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useState } from "react";
import { hrefOf } from "@/lib/search-params";
import { AccountMenu } from "./account-menu";
import { Logo } from "./logo";

const pages = [
  { name: "Payments", href: "/payments", icon: CreditCardIcon },
  { name: "Refunds", href: "/refunds", icon: InboxIcon },
  { name: "Evals", href: "/evals", icon: ChartColumnIcon },
  { name: "Webhooks", href: "/webhooks", icon: WebhookIcon },
  { name: "API keys", href: "/api-keys", icon: KeyIcon },
];

type MenuProps = {
  email: string;
  /** Requests that need approval, and unclear refunds. */
  waitingForYou: number;
};

function Menu({
  email,
  waitingForYou,
  onNavigate,
}: MenuProps & { onNavigate?: () => void }) {
  const pathname = usePathname();
  return (
    <>
      <nav aria-label="Main" className="flex flex-col gap-1">
        {pages.map(({ name, href, icon: Icon }) => {
          const isActive = pathname === href || pathname.startsWith(`${href}/`);
          return (
            <Link
              key={href}
              href={href}
              onClick={onNavigate}
              aria-current={isActive ? "page" : undefined}
              className={cn(
                "flex h-11 items-center gap-2 rounded-md px-2 text-muted-foreground transition-colors hover:text-foreground md:h-9",
                isActive &&
                  "bg-sidebar-accent font-medium text-sidebar-accent-foreground",
              )}
            >
              <Icon className="size-4" strokeWidth={1.5} aria-hidden="true" />
              {name}
              {href === "/refunds" && waitingForYou > 0 && (
                <span className="ml-auto font-mono text-xs">
                  {waitingForYou}
                  <span className="sr-only"> waiting for you</span>
                </span>
              )}
            </Link>
          );
        })}
      </nav>
      <div className="mt-auto flex flex-col gap-3 border-t pt-4">
        <Badge variant="outline" className="ml-2">
          Test mode
        </Badge>
        <AccountMenu email={email} />
      </div>
    </>
  );
}

export const Sidebar = (props: MenuProps) => (
  <aside className="sticky top-0 hidden h-svh w-60 shrink-0 flex-col gap-6 border-r bg-sidebar px-4 pt-6 pb-5 text-sidebar-foreground md:flex">
    <Link
      href="/payments"
      className="mx-2 flex h-6 items-center self-start rounded-md"
    >
      <Logo />
    </Link>
    <Menu {...props} />
  </aside>
);

/** On a phone, a payment or a picked row is a page of its own. This finds the way back. */
function useWayBack() {
  const pathname = usePathname();
  const query = useSearchParams();
  if (pathname.startsWith("/payments/")) {
    return { name: "Payments", href: "/payments" };
  }
  if (
    pathname === "/refunds" &&
    (query.has("refund") || query.has("request"))
  ) {
    return {
      name: "Refunds",
      href: hrefOf(pathname, { tab: query.get("tab") }),
    };
  }
  if (pathname === "/webhooks" && query.has("event")) {
    const { event, ...rest } = Object.fromEntries(query);
    return { name: "Webhooks", href: hrefOf(pathname, rest) };
  }
}

export function PhoneBar(props: MenuProps) {
  const [isOpen, setIsOpen] = useState(false);
  const back = useWayBack();
  return (
    <div className="sticky top-0 z-40 flex h-14 items-center gap-2 border-b bg-sidebar px-4 text-sidebar-foreground md:hidden">
      {back ? (
        <Link
          href={back.href}
          className="flex h-11 items-center gap-3 rounded-md pr-2 text-base font-semibold"
        >
          <ArrowLeftIcon className="size-4" strokeWidth={1.5} aria-hidden />
          <span className="sr-only">Back to </span>
          {back.name}
        </Link>
      ) : (
        <Link href="/payments" className="flex h-11 items-center rounded-md">
          <Logo />
        </Link>
      )}
      <Badge variant="outline" className="ml-auto">
        Test mode
      </Badge>
      <Sheet open={isOpen} onOpenChange={setIsOpen}>
        <SheetTrigger
          render={
            <Button variant="ghost" size="icon" aria-label="Open the menu" />
          }
        >
          <MenuIcon strokeWidth={1.5} />
        </SheetTrigger>
        <SheetContent
          side="left"
          className="gap-6 bg-sidebar px-4 pt-6 pb-5 text-sidebar-foreground"
        >
          <SheetTitle className="px-2">
            <Logo />
          </SheetTitle>
          <SheetDescription className="sr-only">
            The pages of the dashboard, and your account.
          </SheetDescription>
          <Menu {...props} onNavigate={() => setIsOpen(false)} />
        </SheetContent>
      </Sheet>
    </div>
  );
}
