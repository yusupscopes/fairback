"use client";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@workspace/ui/components/alert-dialog";
import { Button } from "@workspace/ui/components/button";
import { useState } from "react";
import { useAction } from "@/components/action-button";
import { revokeApiKeyAction } from "./actions";

export function RevokeApiKey({ id, name }: { id: string; name: string }) {
  const [isOpen, setIsOpen] = useState(false);
  const { isRunning, run } = useAction();
  return (
    <AlertDialog open={isOpen} onOpenChange={setIsOpen}>
      <AlertDialogTrigger render={<Button variant="ghost" size="sm" />}>
        Revoke<span className="sr-only"> {name}</span>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Revoke “{name}”?</AlertDialogTitle>
          <AlertDialogDescription>
            The app that uses this key can’t call Fairback any more. You can’t
            undo this.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep key</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={isRunning}
            onClick={() =>
              run(
                () => revokeApiKeyAction({ id }),
                () => setIsOpen(false),
              )
            }
          >
            Revoke key
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
