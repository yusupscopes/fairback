export type SearchParams = Promise<
  Record<string, string | string[] | undefined>
>;

/** The value of one field in the URL. Nothing if it is empty or there twice. */
export function readText(value: string | string[] | undefined) {
  const text = typeof value === "string" ? value.trim() : "";
  // Postgres refuses a zero byte.
  return text && !text.includes("\u0000") ? text.slice(0, 255) : undefined;
}

export function readNumber(value: string | string[] | undefined) {
  const number = Number(readText(value));
  return Number.isSafeInteger(number) && number > 0 ? number : undefined;
}

/** Only one of the allowed words counts. */
export const readOneOf = <T extends string>(
  value: string | string[] | undefined,
  allowed: readonly T[],
): T | undefined => allowed.find((word) => word === value);

/** Builds a link, and leaves out empty fields. */
export function hrefOf(
  path: string,
  fields: Record<string, string | number | null | undefined>,
) {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(fields)) {
    if (value !== undefined && value !== null && value !== "")
      query.set(name, String(value));
  }
  return query.size > 0 ? `${path}?${query}` : path;
}
