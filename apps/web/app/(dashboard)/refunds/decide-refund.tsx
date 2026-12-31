"use client";

import { Button } from "@workspace/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@workspace/ui/components/card";
import { Checkbox } from "@workspace/ui/components/checkbox";
import { useState } from "react";
import { useAction } from "@/components/action-button";
import { markRefundFailedAction, retryRefundAction } from "./actions";

/** Both choices are only right if Stripe has no refund, so a person has to look first. */
export function DecideRefund({ id }: { id: string }) {
  const [hasChecked, setHasChecked] = useState(false);
  const { isRunning, run } = useAction();
  const decide = (action: typeof retryRefundAction) =>
    // The next decision needs a new look at Stripe.
    run(
      () => action({ id, checkedStripe: true }),
      () => setHasChecked(false),
    );
  const isDisabled = !hasChecked || isRunning;
  return (
    <Card>
      <CardHeader>
        <CardTitle>If it is still unclear</CardTitle>
        <CardDescription>
          Look at this payment in the Stripe dashboard first
        </CardDescription>
      </CardHeader>
      <CardContent>
        <label
          htmlFor="checked-stripe"
          className="flex items-center gap-2 max-md:min-h-11"
        >
          <Checkbox
            id="checked-stripe"
            checked={hasChecked}
            onCheckedChange={setHasChecked}
          />
          I checked Stripe. It shows no refund for this payment.
        </label>
      </CardContent>
      <CardFooter>
        <Button
          variant="outline"
          size="sm"
          disabled={isDisabled}
          onClick={() => decide(retryRefundAction)}
        >
          Retry refund
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={isDisabled}
          onClick={() => decide(markRefundFailedAction)}
        >
          Mark as failed
        </Button>
      </CardFooter>
    </Card>
  );
}
