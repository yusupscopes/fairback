import { readdirSync } from "node:fs";
import { join } from "node:path";
import type { FairbackError } from "@workspace/core";
import {
  createPaidOrder,
  createPaidPayment,
  createTestCore,
  type TestCore,
} from "@workspace/core/testing";
import {
  apiKeys,
  refundRequests,
  refunds,
  sessions,
  webhookEvents,
} from "@workspace/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { getServer } from "@/lib/server";
import { createTestAuth, EMAIL } from "@/lib/testing";

const SECRET = "a-secret-that-is-only-for-the-tests";
const request = vi.hoisted(() => ({ cookie: "" }));
// Outside Next.js there is no current request.
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ cookie: request.cookie }),
  cookies: async () => ({ set: () => {} }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

let test: TestCore;
let web: ReturnType<typeof createTestAuth>;
beforeAll(async () => {
  test = await createTestCore();
  vi.stubEnv("DATABASE_URL", test.url);
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_local");
  vi.stubEnv("ENABLE_FAKE_PROVIDER", "true");
  vi.stubEnv("BETTER_AUTH_SECRET", SECRET);
  vi.stubEnv("BETTER_AUTH_URL", "http://localhost:3000");
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
  web = createTestAuth(test.core, { secret: SECRET });
  await web.createUser();
});
afterAll(async () => {
  const { core } = await getServer();
  await core.jobs.stop();
  await core.db.$client.end();
  await test.close();
});

/** Everything in the app folder, so a new page or action is checked without a change here. */
const files = readdirSync(import.meta.dirname, { recursive: true })
  .map(String)
  .sort();
const PUBLIC_PAGES = [
  "(auth)/forgot-password/page.tsx",
  "(auth)/reset-password/page.tsx",
  "(auth)/sign-in/page.tsx",
  "page.tsx",
];
const pages = files.filter(
  (file) => /(page|layout)\.tsx$/.test(file) && file.startsWith("(dashboard)"),
);
const actionFiles = files.filter((file) => file.endsWith("actions.ts"));

// Loading every page takes seconds the first time. That is no part of what the tests check, so it
// doesn't count for their time limit.
beforeAll(async () => {
  for (const file of [...pages, ...actionFiles])
    await import(/* @vite-ignore */ join(import.meta.dirname, file));
}, 60_000);

type Call = () => Promise<unknown>;

/** Opens each page with a real payment, so a page without a check would show it. */
async function openPages(): Promise<[string, Call][]> {
  const { id } = await createPaidPayment(test);
  return Promise.all(
    pages.map(async (file): Promise<[string, Call]> => {
      const { default: Page } = await import(
        /* @vite-ignore */ join(import.meta.dirname, file)
      );
      return [
        file,
        () =>
          Page({
            params: Promise.resolve({ id }),
            searchParams: Promise.resolve({}),
            children: null,
          }),
      ];
    }),
  );
}

/** A refund request that waits for a person. */
async function createRequest() {
  const { order, payment } = await createPaidOrder(test);
  const id = `rr_${crypto.randomUUID()}`;
  await test.core.db.insert(refundRequests).values({
    id,
    orderId: order.id,
    customerId: order.customerId,
    message: "Refund me.",
    status: "needs_human",
  });
  return { id, paymentId: payment.id };
}

/** Calls each action with input that would work for someone who is signed in. */
async function callActions(): Promise<[string, Call][]> {
  const payment = await createPaidPayment(test);
  const { id: toReject } = await createRequest();
  const input: Record<string, unknown> = {
    createRefundAction: {
      paymentId: payment.id,
      amount: "$10.00",
      reason: "Damaged",
      requestId: crypto.randomUUID(),
    },
    approveRequestAction: { ...(await createRequest()), amount: "$24.00" },
    rejectRequestAction: { id: toReject, decisionReason: "Not covered." },
    checkRefundAction: { id: "ref_1" },
    retryRefundAction: { id: "ref_1", checkedStripe: true },
    markRefundFailedAction: { id: "ref_1", checkedStripe: true },
    processWebhookAgainAction: { id: 1 },
    createApiKeyAction: { name: "Mine" },
    revokeApiKeyAction: { id: "key_1" },
  };
  const calls: [string, Call][] = [];
  for (const file of actionFiles) {
    const actions = await import(
      /* @vite-ignore */ join(import.meta.dirname, file)
    );
    for (const [name, action] of Object.entries(actions)) {
      if (!(name in input)) throw new Error(`Add input for ${name}`);
      calls.push([
        name,
        () => (action as (value: unknown) => Promise<unknown>)(input[name]),
      ]);
    }
  }
  return calls;
}

/** Where a call sends the visitor. `redirect()` throws an error that Next.js turns into an answer. */
const redirectOf = (call: Call) =>
  call().then(
    () => "nowhere",
    (error: FairbackError & { digest?: string }) =>
      error.digest?.split(";")[2] ?? `an error: ${error.message}`,
  );
const allTo = (calls: [string, Call][], place: string) =>
  Object.fromEntries(calls.map(([name]) => [name, place]));
const run = async (calls: [string, Call][]) =>
  Object.fromEntries(
    await Promise.all(
      calls.map(async ([name, call]) => [name, await redirectOf(call)]),
    ),
  );
const countChanges = async () => ({
  refunds: await test.core.db.$count(refunds),
  keys: await test.core.db.$count(apiKeys),
  webhooks: await test.core.db.$count(webhookEvents),
  waitingRequests: await test.core.db.$count(
    refundRequests,
    eq(refundRequests.status, "needs_human"),
  ),
});

it("only the landing, sign-in and password pages are public", () => {
  const outside = files.filter(
    (file) => file.endsWith("page.tsx") && !file.startsWith("(dashboard)"),
  );
  expect(outside).toEqual(PUBLIC_PAGES);
  expect(pages.length).toBeGreaterThanOrEqual(6);
  expect(actionFiles).toHaveLength(4);
});

it("T17: every page and action refuses a visitor without a session", async () => {
  const calls = [...(await openPages()), ...(await callActions())];
  const before = await countChanges();
  for (const cookie of ["", "better-auth.session_token=made-up.signature"]) {
    request.cookie = cookie;
    expect(await run(calls)).toEqual(allTo(calls, "/sign-in"));
  }
  expect(await countChanges()).toEqual(before);
});

it("T17: every page and action refuses someone whose session has ended", async () => {
  const calls = [...(await openPages()), ...(await callActions())];
  const before = await countChanges();

  // The session is over its time.
  request.cookie = await web.startSession();
  await test.core.db
    .update(sessions)
    .set({ expiresAt: new Date(Date.now() - 1000) });
  expect(await run(calls)).toEqual(allTo(calls, "/sign-in"));

  // The person signed out, and someone kept the cookie.
  request.cookie = await web.startSession();
  await web.send("/sign-out", {}, request.cookie);
  expect(await run(calls)).toEqual(allTo(calls, "/sign-in"));

  expect(await countChanges()).toEqual(before);
});

it("the same calls work with a session, so the refusals come from the check", async () => {
  request.cookie = await web.startSession();
  const calls = [...(await openPages()), ...(await callActions())];
  const before = await countChanges();

  expect(await run(calls)).toEqual(allTo(calls, "nowhere"));

  expect(await countChanges()).toEqual({
    ...before,
    // From "Refund payment", and from "Approve refund".
    refunds: before.refunds + 2,
    keys: before.keys + 1,
    waitingRequests: before.waitingRequests - 2,
  });
  const [refund] = await test.core.db.select().from(refunds);
  const { core } = await getServer();
  const user = await core.db.query.users.findFirst();
  expect(user?.email).toBe(EMAIL);
  expect(refund?.createdBy).toBe(user?.id);
});
