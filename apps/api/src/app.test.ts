import { connect, createServer, type Socket } from "node:net";
import { createTestCore, type TestCore } from "@workspace/core/testing";
import { createDb } from "@workspace/db";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createApp } from "./app";

let test: TestCore;
beforeAll(async () => {
  test = await createTestCore();
});
afterAll(() => test.close());

/** Sits in front of the real Postgres. While frozen, connections stay open but nothing answers. */
async function freezableProxy(databaseUrl: string) {
  const target = new URL(databaseUrl);
  const sockets = new Set<Socket>();
  let frozen = false;

  const server = createServer((client) => {
    const upstream = connect(Number(target.port), target.hostname);
    for (const [from, to] of [
      [client, upstream],
      [upstream, client],
    ] as const) {
      sockets.add(from);
      from.on("data", (chunk) => {
        if (!frozen) to.write(chunk);
      });
      from.on("error", () => to.destroy());
      from.on("close", () => to.destroy());
    }
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));

  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No port");
  const url = new URL(databaseUrl);
  url.host = `127.0.0.1:${address.port}`;

  return {
    url: url.href,
    setFrozen: (value: boolean) => {
      frozen = value;
    },
    close: () => {
      for (const socket of sockets) socket.destroy();
      server.close();
    },
  };
}

it("is healthy and ready when the database answers", async () => {
  const app = createApp(test.core);
  expect((await app.request("/healthz")).status).toBe(200);
  expect((await app.request("/readyz")).status).toBe(200);
});

it("is healthy but not ready when the database is down", async () => {
  // Nothing listens on port 1.
  const db = createDb("postgres://nobody:secret@127.0.0.1:1/none");
  const app = createApp({ ...test.core, db });
  expect((await app.request("/healthz")).status).toBe(200);

  const ready = await app.request("/readyz");
  expect(ready.status).toBe(503);
  expect(await ready.text()).not.toContain("secret");
  await db.$client.end();
});

it("answers quickly when the database freezes, and recovers without a restart", async () => {
  const proxy = await freezableProxy(test.url);
  const db = createDb(proxy.url);
  const app = createApp({ ...test.core, db });
  expect((await app.request("/readyz")).status).toBe(200);

  proxy.setFrozen(true);
  const start = Date.now();
  // More checks than the pool has connections. None of them may keep one.
  const frozen = await Promise.all(
    Array.from({ length: 12 }, () => app.request("/readyz")),
  );
  expect(frozen.map((response) => response.status)).toEqual(
    Array(12).fill(503),
  );
  expect(Date.now() - start).toBeLessThan(3_000);

  proxy.setFrozen(false);
  await expect
    .poll(async () => (await app.request("/readyz")).status, { timeout: 8_000 })
    .toBe(200);

  await db.$client.end();
  proxy.close();
}, 20_000);
