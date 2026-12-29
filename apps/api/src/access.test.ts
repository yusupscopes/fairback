import { apiKeys, rateLimits } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "./app";
import { createTestApi, readJson, type TestApi } from "./testing";

let api: TestApi;
beforeAll(async () => {
  api = await createTestApi();
});
afterAll(() => api.close());

const statusWith = async (authorization?: string) => {
  const response = await api.app.request("/v1/payments", {
    headers: authorization === undefined ? {} : { authorization },
  });
  const { error } = await readJson(response);
  return [response.status, error?.code];
};

describe("API keys", () => {
  it("T13: a missing, wrong or revoked key returns 401, also when no keys exist", async () => {
    const refused = [401, "unauthorized"];
    const { db } = api.core;
    expect(await statusWith(`Bearer ${api.key}`)).toEqual([200, undefined]);
    for (const value of [
      undefined,
      "",
      "Bearer",
      "Bearer ",
      "Bearer undefined",
      `Basic ${api.key}`,
      api.key,
      `Bearer ${api.key}x`,
      `Bearer ${api.key.slice(0, -1)}`,
      `Bearer fb_test_${"a".repeat(43)}`,
    ]) {
      expect([value, ...(await statusWith(value))]).toEqual([
        value,
        ...refused,
      ]);
    }

    // The hash in the database isn't a key.
    const [saved] = await db.select().from(apiKeys);
    expect(await statusWith(`Bearer ${saved?.keyHash}`)).toEqual(refused);

    await db.update(apiKeys).set({ revokedAt: new Date() });
    expect(await statusWith(`Bearer ${api.key}`)).toEqual(refused);

    await db.delete(rateLimits);
    await db.delete(apiKeys);
    expect(await statusWith(`Bearer ${api.key}`)).toEqual(refused);
    expect(await statusWith()).toEqual(refused);
    if (saved) await db.insert(apiKeys).values({ ...saved, revokedAt: null });
  });

  it("T13: guards every /v1 path in the API reference, and unknown ones", async () => {
    const reference = await readJson(await api.app.request("/openapi.json"));
    const calls = Object.entries<object>(reference.paths).flatMap(
      ([path, methods]) =>
        Object.keys(methods).map((method) => [method.toUpperCase(), path]),
    );
    const guarded = calls.filter(([, path]) => path?.startsWith("/v1/"));
    expect(guarded.length).toBeGreaterThanOrEqual(4);
    for (const [method, path] of [...guarded, ["GET", "/v1/other"]]) {
      const response = await api.app.request(path ?? "", { method });
      expect([method, path, response.status]).toEqual([method, path, 401]);
    }
  });

  it("saves only a hash and the last four characters, and when the key was last used", async () => {
    const [saved] = await api.core.db.select().from(apiKeys);
    expect(api.key).toMatch(/^fb_test_[\w-]{43}$/);
    expect(JSON.stringify(saved)).not.toContain(api.key.slice(8, -4));
    expect(saved?.lastFour).toBe(api.key.slice(-4));
    expect(saved?.lastUsedAt).toBeInstanceOf(Date);
  });
});

describe("the rate limit", () => {
  it("allows 100 requests a minute for each key, then says when to try again", async () => {
    const { db } = api.core;
    // Starts in a fresh minute, so the count can't reset during the test.
    const { rows } = await db.execute<{ left: number }>(
      sql`SELECT 60 - extract(second FROM now())::float AS left`,
    );
    const left = Number(rows[0]?.left);
    if (left < 10) await new Promise((r) => setTimeout(r, left * 1000 + 50));

    await db.delete(rateLimits);
    const responses = await Promise.all(
      Array.from({ length: 105 }, () => api.send("GET", "/v1/payments")),
    );
    const refused = responses.filter((response) => response.status === 429);
    expect(refused).toHaveLength(5);
    const wait = Number(refused[0]?.headers.get("retry-after"));
    expect(wait).toBeGreaterThan(0);
    expect(wait).toBeLessThanOrEqual(60);
    expect(await refused[0]?.json()).toMatchObject({
      error: { code: "rate_limited" },
    });

    // A new minute starts again at zero.
    await db
      .update(rateLimits)
      .set({ windowStart: sql`window_start - interval '1 minute'` })
      .where(eq(rateLimits.apiKeyId, api.apiKeyId));
    expect((await api.send("GET", "/v1/payments")).status).toBe(200);
  }, 30_000);
});

describe("errors and logs", () => {
  it("hides the details of an unexpected error, and logs them with the request ID", async () => {
    const broken = createBrokenApi();
    const response = await broken.request("/v1/payments", {
      headers: { authorization: `Bearer ${api.key}` },
    });
    expect(response.status).toBe(500);
    const { error } = await readJson(response);
    expect(error).toEqual({
      code: "internal_error",
      message: expect.stringMatching(/^Something went wrong on our side/),
      request_id: response.headers.get("x-request-id"),
    });
    const line = api.logs.map((l) => JSON.parse(l)).find((l) => l.err);
    expect(line).toMatchObject({
      level: 50,
      request_id: error.request_id,
      err: { message: "secret detail" },
    });
  });

  it("never logs an API key", async () => {
    await api.send("GET", "/v1/payments");
    expect(api.logs.length).toBeGreaterThan(0);
    expect(api.logs.join("")).not.toContain(api.key);
  });
});

function createBrokenApi() {
  const db = new Proxy(api.core.db, {
    get() {
      throw new Error("secret detail");
    },
  });
  return createApp({ ...api.core, db });
}
