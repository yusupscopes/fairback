import { createTestDb } from "@workspace/db/testing";
import { afterAll, beforeAll, expect, it } from "vitest";
import {
  checkApiKey,
  createApiKey,
  listApiKeys,
  revokeApiKey,
} from "./api-keys";

let test: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  test = await createTestDb();
});
afterAll(() => test.close());

it("lists keys without the key or its hash, and a revoked key stops working", async () => {
  const { db } = test;
  const first = await createApiKey(db, "Local development");
  const second = await createApiKey(db, "Store backend");

  const listed = await listApiKeys(db);
  expect(listed.map(({ name }) => name)).toEqual([
    "Store backend",
    "Local development",
  ]);
  expect(listed[0]).toMatchObject({ lastFour: second.key.slice(-4) });
  expect(Object.keys(listed[0] ?? {})).not.toContain("keyHash");
  expect(JSON.stringify(listed)).not.toContain(second.key);

  await revokeApiKey(db, first.id);
  expect(await checkApiKey(db, first.key)).toBeUndefined();
  expect(await checkApiKey(db, second.key)).toBe(second.id);

  const revokedAt = async () => (await listApiKeys(db))[1]?.revokedAt;
  const before = await revokedAt();
  expect(before).toBeInstanceOf(Date);
  await revokeApiKey(db, first.id);
  expect(await revokedAt()).toEqual(before);
});
