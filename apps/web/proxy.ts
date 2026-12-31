import { getSessionCookie } from "better-auth/cookies";
import { type NextRequest, NextResponse } from "next/server";

/**
 * Sends visitors without a cookie to the sign-in page, and remembers where they wanted to go. This
 * is only a shortcut and not a security check, because anyone can make up a cookie. The check is
 * `requireUser()`, in every page and action.
 */
export function proxy(request: NextRequest) {
  const isPage = request.method === "GET" || request.method === "HEAD";
  if (!isPage || getSessionCookie(request)) return NextResponse.next();
  const { pathname, search } = request.nextUrl;
  const signIn = new URL("/sign-in", request.url);
  signIn.searchParams.set("next", pathname + search);
  return NextResponse.redirect(signIn);
}

export const config = {
  // Everything except the landing page, the sign-in and password pages, Better Auth's own routes,
  // Next.js's files, and files in public/, which have a dot in their name.
  matcher: [
    "/((?!api/auth/|_next/|sign-in$|forgot-password$|reset-password$|.*\\.[^/]*$).+)",
  ],
};
