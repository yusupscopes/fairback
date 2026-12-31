"use client";

import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@workspace/ui/components/alert";
import { Button } from "@workspace/ui/components/button";

/** For every page of the dashboard. The menu stays, so people can go on. */
export default function DashboardError({ retry }: { retry: () => void }) {
  return (
    <>
      <Alert variant="destructive">
        <AlertTitle>This page didn’t load</AlertTitle>
        <AlertDescription>
          Something went wrong on our side. No payment or refund was changed.
        </AlertDescription>
      </Alert>
      <Button variant="outline" className="self-start" onClick={retry}>
        Load again
      </Button>
    </>
  );
}
