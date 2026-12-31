"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { newApiKeyForm } from "@workspace/db/validation";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@workspace/ui/components/alert";
import { Button } from "@workspace/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@workspace/ui/components/dialog";
import { toast } from "@workspace/ui/components/toast";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { TextField } from "@/components/text-field";
import { createApiKeyAction } from "./actions";

type NewKey = { name: string; secret: string };

export function CreateApiKey() {
  const [isOpen, setIsOpen] = useState(false);
  const [created, setCreated] = useState<NewKey>();
  return (
    <Dialog
      open={isOpen}
      // A click beside the dialog would lose the key for good.
      disablePointerDismissal={created !== undefined}
      onOpenChange={(open) => {
        setIsOpen(open);
        if (open) setCreated(undefined);
      }}
      // Not before it has closed, or the form would flash.
      onOpenChangeComplete={(open) => {
        if (!open) setCreated(undefined);
      }}
    >
      <DialogTrigger render={<Button className="max-sm:w-full" />}>
        Create API key
      </DialogTrigger>
      <DialogContent showCloseButton={false}>
        {created ? (
          <ShowKey {...created} />
        ) : (
          <NameKey onCreated={setCreated} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function NameKey({ onCreated }: { onCreated: (created: NewKey) => void }) {
  const [problem, setProblem] = useState<string>();
  const { register, handleSubmit, formState } = useForm({
    resolver: zodResolver(newApiKeyForm),
    defaultValues: { name: "" },
  });
  const create = handleSubmit(async (input) => {
    try {
      const result = await createApiKeyAction(input);
      if (result.ok) onCreated(result.data);
      else setProblem(result.message);
    } catch {
      setProblem(
        "Fairback didn’t answer. Look at the list before you try again.",
      );
    }
  });
  return (
    <>
      <DialogHeader>
        <DialogTitle>Create API key</DialogTitle>
        <DialogDescription>
          Name it after the app that will use it.
        </DialogDescription>
      </DialogHeader>
      <form method="post" onSubmit={create} noValidate className="grid gap-4">
        {problem && (
          <Alert variant="destructive">
            <AlertTitle>No key to show</AlertTitle>
            <AlertDescription>{problem}</AlertDescription>
          </Alert>
        )}
        <TextField
          id="name"
          label="Name"
          autoComplete="off"
          error={formState.errors.name?.message}
          {...register("name")}
        />
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>
            Cancel
          </DialogClose>
          <Button type="submit" disabled={formState.isSubmitting}>
            Create API key
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}

function ShowKey({ name, secret }: NewKey) {
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(secret);
      toast.add({ title: "The key is copied.", type: "success" });
    } catch {
      toast.add({
        title: "The browser refused. Select the key and copy it yourself.",
        type: "error",
      });
    }
  };
  return (
    <>
      <DialogHeader>
        <DialogTitle>Copy your API key</DialogTitle>
        <DialogDescription>
          This is the only time we show it. If you lose it, create a new one.
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-2">
        <p className="text-xs font-medium">{name}</p>
        <code className="rounded-md bg-muted p-3 font-mono text-[13px] break-all select-all">
          {secret}
        </code>
      </div>
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>Done</DialogClose>
        <Button onClick={copy}>Copy key</Button>
      </DialogFooter>
    </>
  );
}
