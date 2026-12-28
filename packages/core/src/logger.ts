import { type DestinationStream, pino } from "pino";

/** Fields that never reach the logs, in lower case. */
const PRIVATE_FIELDS = new Set([
  // Keys, tokens and passwords
  "authorization",
  "cookie",
  "set-cookie",
  "password",
  "secret",
  "token",
  "key",
  "apikey",
  "api_key",
  "database_url",
  "stripe_secret_key",
  "stripe_webhook_secret",
  "better_auth_secret",
  "resend_api_key",
  "openai_api_key",
  "r2_secret_access_key",
  // Customer messages, request bodies and full provider responses
  "message",
  "body",
  "payload",
]);
const MAX_DEPTH = 8;

/** Drizzle puts every value of a failed query in the message, so keep only the SQL. */
const errorText = (error: Error) =>
  "query" in error && "params" in error
    ? `Failed query: ${error.query}`
    : error.message;

/** Keeps what helps to find a bug. Other fields can hold saved values or provider responses. */
const cleanError = (error: Error, depth: number) => ({
  type: error.name,
  message: errorText(error),
  stack: error.stack?.replace(error.message, () => errorText(error)),
  code: "code" in error ? error.code : undefined,
  cause:
    error.cause instanceof Error ? clean(error.cause, depth + 1) : undefined,
});

function clean(value: unknown, depth = 0): unknown {
  if (typeof value !== "object" || value === null || value instanceof Date)
    return value;
  if (depth > MAX_DEPTH) return "[too deep]";
  if (value instanceof Error) return cleanError(value, depth);
  if (Array.isArray(value)) return value.map((item) => clean(item, depth + 1));
  return cleanFields(value, depth);
}

const cleanFields = (fields: object, depth = 0): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(fields).map(([name, value]) => [
      name,
      PRIVATE_FIELDS.has(name.toLowerCase())
        ? "[removed]"
        : clean(value, depth + 1),
    ]),
  );

/**
 * JSON logs without private fields. This goes by field name, so it can't find a secret inside
 * a sentence: never put keys, tokens or customer messages in the log text itself.
 */
export function createLogger(app: string, destination?: DestinationStream) {
  return pino(
    {
      name: app,
      formatters: { log: (fields) => cleanFields(fields) },
      // The error is already clean here. Pino's own step would replace its name with "Object".
      serializers: { err: (error) => error },
      hooks: {
        // Without its own text, pino uses the error's full message as the log text.
        logMethod(args, method) {
          const [first, text] = args as [unknown, string?];
          const error =
            first instanceof Error
              ? first
              : (first as { err?: unknown } | null)?.err;
          if (error instanceof Error && text === undefined) {
            method.call(
              this,
              { ...(first === error ? {} : (first as object)), err: error },
              errorText(error),
            );
          } else {
            method.apply(this, args);
          }
        },
      },
    },
    destination,
  );
}

export type Logger = ReturnType<typeof createLogger>;
