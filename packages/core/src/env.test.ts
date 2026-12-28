import { describe, expect, it } from "vitest";
import { baseEnv, parseEnv } from "./env";

const DATABASE_URL = "postgres://user:hunter2@localhost:5432/fairback";
const STRIPE_SECRET_KEY = "sk_test_abc";

function errorFor(source: Record<string, string | undefined>) {
  try {
    parseEnv(baseEnv, source);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("Expected parseEnv to fail");
}

describe("parseEnv", () => {
  it("needs the database and the Stripe key", () => {
    expect(parseEnv(baseEnv, { DATABASE_URL, STRIPE_SECRET_KEY })).toEqual({
      DATABASE_URL,
      STRIPE_SECRET_KEY,
      ENABLE_FAKE_PROVIDER: false,
    });
  });

  it("names a missing variable, and treats empty and blank values as missing", () => {
    for (const value of [undefined, "", "  "]) {
      expect(errorFor({ DATABASE_URL: value, STRIPE_SECRET_KEY })).toContain(
        "DATABASE_URL is missing",
      );
      expect(errorFor({ DATABASE_URL, STRIPE_SECRET_KEY: value })).toContain(
        "STRIPE_SECRET_KEY is missing",
      );
    }
  });

  it.each([
    "sk_live_",
    "rk_live_",
    " sk_live_",
  ])("refuses a Stripe key starting with %j", (p) => {
    const message = errorFor({ DATABASE_URL, STRIPE_SECRET_KEY: `${p}abc123` });
    expect(message).toContain("STRIPE_SECRET_KEY is a live key");
    expect(message).not.toContain("abc123");
  });

  it("accepts Stripe test keys", () => {
    for (const key of ["sk_test_abc", "rk_test_abc"]) {
      expect(
        parseEnv(baseEnv, { DATABASE_URL, STRIPE_SECRET_KEY: key })
          .STRIPE_SECRET_KEY,
      ).toBe(key);
    }
  });

  it("never prints a value", () => {
    const message = errorFor({
      DATABASE_URL: "mysql://user:hunter2@localhost/fairback",
      ENABLE_FAKE_PROVIDER: "hunter3",
    });
    expect(message).toContain("DATABASE_URL must be");
    expect(message).toContain("ENABLE_FAKE_PROVIDER must be");
    expect(message).not.toMatch(/hunter/);
  });
});
