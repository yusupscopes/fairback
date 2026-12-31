export const HOME = "/payments";

/**
 * Where to go after sign-in. `next` comes from the URL, so anyone can write a link with any value.
 * Only a page on this site counts.
 */
export function safeNext(next: unknown): string {
  if (typeof next !== "string" || !next.startsWith("/")) return HOME;
  // Read it the way a browser does: "/\evil.com" and "//evil.com" are other sites.
  const here = "http://here.invalid";
  if (!URL.canParse(next, here)) return HOME;
  const { origin, pathname, search } = new URL(next, here);
  // "/..//evil.com" stays on this site, but its path is "//evil.com", which doesn't.
  if (origin !== here || pathname.startsWith("//")) return HOME;
  return pathname + search;
}
