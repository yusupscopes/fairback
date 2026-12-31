import "server-only";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { getServer } from "./server";

export type User = { id: string; email: string };

/**
 * The one check for every dashboard page and action. It reads the session from the database, and
 * sends everyone without one to the sign-in page. A layout can't do this for its pages, because
 * Next.js doesn't run it again when someone moves between them.
 */
export const requireUser = cache(async (): Promise<User> => {
  // First, because it tells Next.js not to build these pages in advance. The build has no database.
  const visitor = await headers();
  const { auth } = await getServer();
  const session = await auth.api.getSession({ headers: visitor });
  if (!session) redirect("/sign-in");
  const { id, email } = session.user;
  return { id, email };
});
