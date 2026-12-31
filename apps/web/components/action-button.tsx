"use client";

import { Button } from "@workspace/ui/components/button";
import { toast } from "@workspace/ui/components/toast";
import { useTransition } from "react";
import type { ActionResult } from "@/lib/safe-action";

/** Runs an action and shows a toast with what happened. The action returns that text. */
export function useAction() {
  const [isRunning, startTransition] = useTransition();
  const run = (
    action: () => Promise<ActionResult<string>>,
    onDone?: () => void,
  ) =>
    startTransition(async () => {
      try {
        const result = await action();
        if (result.ok) {
          toast.add({ title: result.data, type: "success" });
          onDone?.();
        } else {
          toast.add({ title: result.message, type: "error" });
        }
      } catch {
        toast.add({
          title:
            "Fairback didn’t answer. Reload the page to see what happened.",
          type: "error",
        });
      }
    });
  return { isRunning, run };
}

export function ActionButton({
  action,
  ...props
}: Omit<React.ComponentProps<typeof Button>, "onClick"> & {
  action: () => Promise<ActionResult<string>>;
}) {
  const { isRunning, run } = useAction();
  return (
    <Button
      {...props}
      disabled={props.disabled || isRunning}
      onClick={() => run(action)}
    />
  );
}
