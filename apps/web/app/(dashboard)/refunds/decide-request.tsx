"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { formatDollars } from "@workspace/core/money";
import {
  approveRequestForm,
  dollarsToCents,
  rejectRequestForm,
} from "@workspace/db/validation";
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
import {
  Field,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@workspace/ui/components/field";
import {
  RadioGroup,
  RadioGroupItem,
} from "@workspace/ui/components/radio-group";
import { toast } from "@workspace/ui/components/toast";
import { useState } from "react";
import { Controller, useForm, useWatch } from "react-hook-form";
import { TextField } from "@/components/text-field";
import { shortId } from "@/lib/ids";
import type { ActionResult } from "@/lib/safe-action";
import { approveRequestAction, rejectRequestAction } from "./actions";

type PaymentChoice = { id: string; amountLeft: number };
type ApproveProps = {
  requestId: string;
  customerId: string;
  /** The order's paid payments that still have money left. */
  payments: PaymentChoice[];
  /** Cents. Null if the policy has no amount. Then the person has to type one. */
  suggested: number | null;
};

export function ApproveDialog(props: ApproveProps) {
  const [isOpen, setIsOpen] = useState(false);
  if (props.payments.length === 0) {
    return (
      <Button size="sm" disabled>
        Nothing to refund
      </Button>
    );
  }
  return (
    <Dialog open={isOpen} onOpenChange={setIsOpen}>
      <DialogTrigger render={<Button size="sm" />}>
        Approve refund
      </DialogTrigger>
      <DialogContent showCloseButton={false}>
        <ApproveForm {...props} onDone={() => setIsOpen(false)} />
      </DialogContent>
    </Dialog>
  );
}

function ApproveForm({
  requestId,
  customerId,
  payments,
  suggested,
  onDone,
}: ApproveProps & { onDone: () => void }) {
  const [only, another] = payments;
  const startAmount = (payment: PaymentChoice | undefined) =>
    suggested === null || !payment
      ? ""
      : formatDollars(Math.min(suggested, payment.amountLeft));
  const { problem, submit } = useDecision(approveRequestAction, onDone);
  const { register, control, handleSubmit, setValue, formState } = useForm({
    // The server reads the typed amount itself, so this sends what the person typed.
    resolver: zodResolver(approveRequestForm, undefined, { raw: true }),
    defaultValues: {
      id: requestId,
      // With several payments, a person has to pick. We don't guess.
      paymentId: another ? "" : (only?.id ?? ""),
      amount: another ? "" : startAmount(only),
    },
  });
  const { errors, isSubmitting } = formState;
  const [paymentId, amount] = useWatch({
    control,
    name: ["paymentId", "amount"],
  });
  const picked = payments.find(({ id }) => id === paymentId);
  const typed = dollarsToCents.safeParse(amount);

  return (
    <form
      method="post"
      onSubmit={handleSubmit(submit)}
      noValidate
      className="grid gap-4"
    >
      <DialogHeader>
        <DialogTitle>
          {typed.success
            ? `Approve refund of ${formatDollars(typed.data)}?`
            : "Approve refund?"}
        </DialogTitle>
        <DialogDescription className="break-words">
          {customerId} gets this money back through Stripe. You can’t undo it.
        </DialogDescription>
      </DialogHeader>
      <Problem title="Nothing confirmed">{problem}</Problem>
      {another && (
        <Controller
          control={control}
          name="paymentId"
          render={({ field }) => (
            <FieldSet>
              <FieldLegend variant="label">
                This order was paid more than once. Which payment?
              </FieldLegend>
              <RadioGroup
                value={field.value}
                onValueChange={(id: string) => {
                  field.onChange(id);
                  setValue(
                    "amount",
                    startAmount(payments.find((payment) => payment.id === id)),
                    // An empty amount isn't a mistake yet.
                    { shouldValidate: suggested !== null },
                  );
                }}
                aria-invalid={errors.paymentId !== undefined}
                aria-describedby={errors.paymentId && "payment-line"}
              >
                {payments.map(({ id, amountLeft }) => (
                  <Field key={id} orientation="horizontal">
                    <RadioGroupItem id={id} value={id} ref={field.ref} />
                    <FieldLabel htmlFor={id} className="font-normal">
                      <span>
                        <span title={id} className="font-mono text-[13px]">
                          {shortId(id)}
                        </span>{" "}
                        · {formatDollars(amountLeft)} left
                      </span>
                    </FieldLabel>
                  </Field>
                ))}
              </RadioGroup>
              {errors.paymentId && (
                <FieldError id="payment-line">Pick a payment.</FieldError>
              )}
            </FieldSet>
          )}
        />
      )}
      <TextField
        id="amount"
        label="Amount"
        inputMode="decimal"
        autoComplete="off"
        className="font-mono md:text-[13px]"
        hint={
          picked &&
          `Up to ${formatDollars(picked.amountLeft)} can be refunded. ${
            suggested === null
              ? "The policy gives no amount, so you decide."
              : "Lower it to refund part."
          }`
        }
        error={errors.amount?.message}
        {...register("amount")}
      />
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button type="submit" disabled={isSubmitting}>
          Approve refund
        </Button>
      </DialogFooter>
    </form>
  );
}

export function RejectDialog({ requestId }: { requestId: string }) {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <Dialog open={isOpen} onOpenChange={setIsOpen}>
      <DialogTrigger render={<Button variant="outline" size="sm" />}>
        Reject
      </DialogTrigger>
      <DialogContent showCloseButton={false}>
        <RejectForm requestId={requestId} onDone={() => setIsOpen(false)} />
      </DialogContent>
    </Dialog>
  );
}

function RejectForm({
  requestId,
  onDone,
}: {
  requestId: string;
  onDone: () => void;
}) {
  const { problem, submit } = useDecision(rejectRequestAction, onDone);
  const { register, handleSubmit, formState } = useForm({
    resolver: zodResolver(rejectRequestForm),
    defaultValues: { id: requestId, decisionReason: "" },
  });
  const { errors, isSubmitting } = formState;
  return (
    <form
      method="post"
      onSubmit={handleSubmit(submit)}
      noValidate
      className="grid gap-4"
    >
      <DialogHeader>
        <DialogTitle>Reject this request?</DialogTitle>
        <DialogDescription>
          No money is sent. The customer can ask again later.
        </DialogDescription>
      </DialogHeader>
      <Problem title="Not rejected yet">{problem}</Problem>
      <TextField
        id="note"
        label="Note"
        autoComplete="off"
        placeholder="The return window has ended"
        hint="Your shop gets this as the reason, and may show it to the customer."
        error={errors.decisionReason?.message}
        {...register("decisionReason")}
      />
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button type="submit" variant="destructive" disabled={isSubmitting}>
          Reject request
        </Button>
      </DialogFooter>
    </form>
  );
}

/** Sends a decision. The first one counts, so pressing again is always safe. */
function useDecision<Input>(
  action: (input: Input) => Promise<ActionResult<string>>,
  onDone: () => void,
) {
  const [problem, setProblem] = useState<string>();
  async function submit(input: Input) {
    try {
      const result = await action(input);
      if (!result.ok) return setProblem(result.message);
      toast.add({ title: result.data, type: "success" });
      onDone();
    } catch {
      setProblem(
        "Fairback didn’t answer. Press the button again: a request is only decided once.",
      );
    }
  }
  return { problem, submit };
}

const Problem = ({
  title,
  children,
}: {
  title: string;
  children: string | undefined;
}) =>
  children && (
    <Alert variant="destructive">
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );

export function CopyLink({ requestId }: { requestId: string }) {
  const copy = async () => {
    const url = new URL("/refunds", window.location.origin);
    url.searchParams.set("request", requestId);
    try {
      await navigator.clipboard.writeText(url.href);
      toast.add({ title: "The link is copied.", type: "success" });
    } catch {
      toast.add({
        title: "The browser refused. Copy the address of this page instead.",
        type: "error",
      });
    }
  };
  return (
    <Button variant="ghost" size="sm" className="ml-auto" onClick={copy}>
      Copy link
    </Button>
  );
}
