import { DrizzleQueryError } from "drizzle-orm";
import { expect, it } from "vitest";
import { createLogger } from "./logger";
import { ProviderRejectedError } from "./providers";

function logged(fields: object) {
  let line = "";
  const logger = createLogger("test", { write: (text) => (line = text) });
  logger.info(fields, "hello");
  expect(line).toContain("hello");
  return line;
}

it("removes secrets at the top level and inside objects", () => {
  const line = logged({
    password: "leak-1",
    apiKey: "leak-2",
    request: { headers: { authorization: "Bearer leak-3", cookie: "leak-4" } },
    env: { STRIPE_SECRET_KEY: "leak-5", DATABASE_URL: "leak-6" },
    user: { token: "leak-7" },
  });
  expect(line).not.toContain("leak");
  expect(line).toContain("[removed]");
});

it("removes customer messages, request bodies and provider payloads", () => {
  const line = logged({
    message: "leak-1",
    request: { body: { message: "leak-2" } },
    event: { payload: { id: "leak-3" } },
    refundRequest: { id: "rr_1", message: "leak-4" },
  });
  expect(line).not.toContain("leak");
});

it("keeps what we need to find a problem", () => {
  const line = JSON.parse(
    logged({
      request_id: "req_1",
      payment_id: "pay_1",
      err: new Error("connection refused"),
    }),
  );
  expect(line).toMatchObject({
    name: "test",
    msg: "hello",
    request_id: "req_1",
    payment_id: "pay_1",
    err: { message: "connection refused" },
  });
});

it("removes private fields at any depth, also inside lists", () => {
  const line = logged({
    a: { b: { c: [{ d: { token: "leak-1", Authorization: "leak-2" } }] } },
  });
  expect(line).not.toContain("leak");
});

it("never logs the values of a failed query, however the error is logged", () => {
  const cause = Object.assign(new Error("duplicate key"), {
    code: "23505",
    detail: "leak-1",
  });
  const error = new DrizzleQueryError(
    "insert into t values ($1)",
    ["leak-2\nleak-3"],
    cause,
  );

  let lines = "";
  const logger = createLogger("test", {
    write: (text) => {
      lines += text;
    },
  });
  logger.error(error);
  logger.error({ err: error });
  logger.error({ err: error, payment_id: "pay_1" }, "Could not save");
  logger.error({ failures: [error] }, "Could not save");

  expect(lines.trim().split("\n")).toHaveLength(4);
  expect(lines).not.toContain("leak");
  expect(lines).toContain("Failed query: insert into t values ($1)");
  expect(lines).toContain("duplicate key");
  expect(lines).toContain("23505");
});

it("survives an object that contains itself", () => {
  const loop: Record<string, unknown> = { request_id: "req_1" };
  loop.self = loop;
  expect(logged(loop)).toContain("req_1");
});

it("keeps the name and code of our own errors", () => {
  const lines: string[] = [];
  const logger = createLogger("test", { write: (line) => lines.push(line) });
  logger.warn(
    { err: new ProviderRejectedError("amount_too_small") },
    "Refused",
  );
  expect(JSON.parse(lines[0] ?? "").err).toMatchObject({
    type: "ProviderRejectedError",
    code: "amount_too_small",
  });
});
