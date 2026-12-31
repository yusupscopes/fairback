"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { formatDollars } from "@workspace/core/money";
import { dollarsToCents, refundForm } from "@workspace/db/validation";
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
import { useForm, useWatch } from "react-hook-form";
import { TextField } from "@/components/text-field";
import { shortId } from "@/lib/ids";
import { createRefundAction } from "../actions";

export function RefundDialog({
  paymentId,
  left,
}: {
  paymentId: string;
  left: number;
}) {
  // Each opening is one refund. A double click or a second try sends the same ID, so it is still
  // that one refund.
  const [requestId, setRequestId] = useState<string>();
  if (left === 0) {
    return (
      <Button disabled className="max-sm:w-full">
        Nothing left to refund
      </Button>
    );
  }
  return (
    <Dialog
      open={requestId !== undefined}
      onOpenChange={(open) =>
        setRequestId(open ? crypto.randomUUID() : undefined)
      }
    >
      <DialogTrigger render={<Button className="max-sm:w-full" />}>
        Refund payment
      </DialogTrigger>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle title={paymentId}>
            Refund {shortId(paymentId)}
          </DialogTitle>
          <DialogDescription>
            The money goes back to the customer through Stripe.
          </DialogDescription>
        </DialogHeader>
        {requestId && (
          <RefundForm
            paymentId={paymentId}
            left={left}
            requestId={requestId}
            onDone={() => setRequestId(undefined)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function RefundForm({
  paymentId,
  left,
  requestId,
  onDone,
}: {
  paymentId: string;
  left: number;
  requestId: string;
  onDone: () => void;
}) {
  const [problem, setProblem] = useState<string>();
  const { register, control, handleSubmit, formState } = useForm({
    // The server reads the typed amount itself, so this sends what the person typed.
    resolver: zodResolver(refundForm, undefined, { raw: true }),
    defaultValues: {
      paymentId,
      requestId,
      amount: formatDollars(left),
      reason: "",
    },
  });
  const { errors, isSubmitting } = formState;
  const typed = dollarsToCents.safeParse(useWatch({ control, name: "amount" }));

  const refund = handleSubmit(async (input) => {
    try {
      const result = await createRefundAction(input);
      if (!result.ok) return setProblem(result.message);
      toast.add({ title: result.data, type: "success" });
      onDone();
    } catch {
      setProblem(
        "Fairback didn’t answer. Press the button again: it is still one refund.",
      );
    }
  });

  return (
    <form method="post" onSubmit={refund} noValidate className="grid gap-4">
      {problem && (
        <Alert variant="destructive">
          <AlertTitle>No refund confirmed</AlertTitle>
          <AlertDescription>{problem}</AlertDescription>
        </Alert>
      )}
      <TextField
        id="amount"
        label="Amount"
        inputMode="decimal"
        autoComplete="off"
        className="font-mono md:text-[13px]"
        hint={`Up to ${formatDollars(left)} can be refunded.`}
        error={errors.amount?.message}
        {...register("amount")}
      />
      <TextField
        id="reason"
        label="Reason"
        autoComplete="off"
        placeholder="Customer returned one item"
        hint="Saved with the refund."
        error={errors.reason?.message}
        {...register("reason")}
      />
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button type="submit" disabled={isSubmitting}>
          {typed.success ? `Refund ${formatDollars(typed.data)}` : "Refund"}
        </Button>
      </DialogFooter>
    </form>
  );
}
