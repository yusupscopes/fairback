type Names = { apiKey: string | null; user: string | null };

/** The name of whoever did something. `id` is what we saved: 'agent', a key ID or a user ID. */
export function nameOf({ apiKey, user }: Names, id: string): string {
  if (apiKey !== null) return apiKey;
  if (user !== null) return user;
  return id === "agent" ? "Agent" : "Unknown";
}
