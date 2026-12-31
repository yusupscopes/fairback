"use client";

import DashboardError from "./(dashboard)/error";

/** For when even the menu can't load, for example because the database is down. */
export default function RootError(props: { retry: () => void }) {
  return (
    <main className="mx-auto flex min-h-svh max-w-md flex-col justify-center gap-6 p-4">
      <DashboardError {...props} />
    </main>
  );
}
