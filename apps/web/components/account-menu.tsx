"use client";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@workspace/ui/components/dropdown-menu";
import { toast } from "@workspace/ui/components/toast";
import { ChevronsUpDownIcon } from "lucide-react";
import { useTheme } from "next-themes";
import { authProblems, postAuth } from "@/lib/auth-request";

async function signOut() {
  const answer = await postAuth("/sign-out");
  // A full page load also forgets everything the browser has kept of the dashboard.
  if (answer === "ok") window.location.assign("/sign-in");
  else toast.add({ title: authProblems.no_answer.text, type: "error" });
}

export function AccountMenu({ email }: { email: string }) {
  const { theme, setTheme } = useTheme();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="flex h-11 items-center justify-between gap-2 rounded-md px-2 text-left text-xs text-muted-foreground hover:bg-sidebar-accent md:h-9">
        <span className="truncate">{email}</span>
        <ChevronsUpDownIcon
          className="size-4 shrink-0"
          strokeWidth={1.5}
          aria-hidden="true"
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Theme</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={theme} onValueChange={setTheme}>
            <DropdownMenuRadioItem value="light">Light</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="dark">Dark</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="system">
              Same as my device
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={signOut}>Sign out</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
