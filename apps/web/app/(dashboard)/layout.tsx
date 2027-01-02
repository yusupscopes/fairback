import { countRefundsInReview, countRequestsToApprove } from "@workspace/core";
import type { Metadata } from "next";
import { Suspense } from "react";
import { PhoneBar, Sidebar } from "@/components/sidebar";
import { getServer } from "@/lib/server";
import { requireUser } from "@/lib/session";

export const metadata: Metadata = { robots: { index: false, follow: false } };

export default async function DashboardLayout({ children }: LayoutProps<"/">) {
  const { email } = await requireUser();
  const { core } = await getServer();
  const [requests, unclear] = await Promise.all([
    countRequestsToApprove(core),
    countRefundsInReview(core),
  ]);
  const menu = { email, waitingForYou: requests + unclear };
  return (
    <div className="flex min-h-svh flex-col md:flex-row">
      <Sidebar {...menu} />
      <Suspense>
        <PhoneBar {...menu} />
      </Suspense>
      <main className="min-w-0 flex-1 p-4 md:p-8">
        <div className="mx-auto flex max-w-6xl flex-col gap-6">{children}</div>
      </main>
    </div>
  );
}
