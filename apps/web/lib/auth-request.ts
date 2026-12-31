/**
 * Calls Better Auth from the browser. This isn't a server action, because Better Auth only counts
 * attempts for requests to its own routes.
 */
export async function postAuth(
  path: string,
  body: Record<string, string> = {},
): Promise<"ok" | "refused" | "too_many" | "no_answer"> {
  try {
    const { ok, status } = await fetch(`/api/auth${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (ok) return "ok";
    if (status === 429) return "too_many";
    return status < 500 ? "refused" : "no_answer";
  } catch {
    return "no_answer";
  }
}

export const authProblems = {
  too_many: {
    title: "Too many tries",
    text: "Wait a minute, then try again.",
  },
  no_answer: {
    title: "That didn’t work",
    text: "Something went wrong on our side. Try again.",
  },
};
