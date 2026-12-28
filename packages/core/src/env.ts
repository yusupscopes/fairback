import { z } from "zod";

/** The variables every app needs. Each app adds its own with `.extend()`. */
export const baseEnv = z.object({
  DATABASE_URL: z.url({
    protocol: /^postgres(ql)?$/,
    error: "must be a postgres:// address",
  }),
  ENABLE_FAKE_PROVIDER: z
    .enum(["true", "false"], "must be true or false")
    .default("false")
    .transform((value) => value === "true"),
  STRIPE_SECRET_KEY: z
    .string()
    .refine(
      (key) => !/^(sk|rk)_live_/.test(key),
      "is a live key, and Fairback only runs in test mode",
    ),
});

export type BaseEnv = z.output<typeof baseEnv>;

/** Checks env variables. An empty value counts as missing. The error never contains a value. */
export function parseEnv<T extends z.ZodType>(
  schema: T,
  source: Record<string, string | undefined> = process.env,
): z.output<T> {
  const values: Record<string, string> = {};
  for (const [name, value] of Object.entries(source)) {
    const trimmed = value?.trim();
    if (trimmed) values[name] = trimmed;
  }

  const result = schema.safeParse(values);
  if (result.success) return result.data;

  const problems = result.error.issues.map((issue) => {
    const name = String(issue.path[0]);
    return name in values
      ? `- ${name} ${issue.message}`
      : `- ${name} is missing`;
  });
  throw new Error(`Env variables need fixing:\n${problems.join("\n")}`);
}

/** Like `parseEnv`, but prints the problem and stops the app. Call it first at startup. */
export function loadEnv<T extends z.ZodType>(schema: T): z.output<T> {
  try {
    return parseEnv(schema);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
