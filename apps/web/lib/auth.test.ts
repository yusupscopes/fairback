import { createTestCore } from "@workspace/core/testing";
import { authRateLimits, sessions, users, verifications } from "@workspace/db";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createTestAuth, EMAIL, PASSWORD } from "./testing";

let server: Awaited<ReturnType<typeof createTestCore>>;
beforeAll(async () => {
  server = await createTestCore();
});
beforeEach(async () => {
  await server.core.db.delete(users);
  await server.core.db.delete(verifications);
  await server.core.db.delete(authRateLimits);
});
afterAll(() => server.close());

it("T16: public sign-up is refused, and no account is created", async () => {
  const web = createTestAuth(server.core);

  const answer = await web.send("/sign-up/email", {
    email: EMAIL,
    password: PASSWORD,
    name: "Visitor",
  });

  expect(answer.status).toBe(400);
  expect(await server.core.db.$count(users)).toBe(0);
});

it("a wrong email and a wrong password give the same answer", async () => {
  const web = createTestAuth(server.core);
  await web.createUser();

  const wrongPassword = await web.signIn("not the password");
  const wrongEmail = await web.signIn(PASSWORD, "nobody@example.com");

  expect(wrongPassword.status).toBe(401);
  expect(wrongEmail.status).toBe(401);
  expect(await wrongEmail.text()).toBe(await wrongPassword.text());
});

it("T19: forgot password says the same for a known and an unknown email", async () => {
  const web = createTestAuth(server.core);
  await web.createUser();
  const sent = web.links.length;

  const known = await web.askForLink();
  const unknown = await web.askForLink("nobody@example.com");

  expect(unknown.status).toBe(known.status);
  expect(await unknown.text()).toBe(await known.text());
  expect(web.links).toHaveLength(sent + 1);
});

it("T19: forgot password answers before the email is sent", async () => {
  await createTestAuth(server.core).createUser();
  let sendIt = () => {};
  const sent: string[] = [];
  const later: Promise<unknown>[] = [];
  const web = createTestAuth(server.core, {
    sendPasswordEmail: async ({ userId }) => {
      await new Promise<void>((resolve) => {
        sendIt = resolve;
      });
      sent.push(userId);
    },
    afterAnswer: (work) => later.push(work),
  });

  const answer = await web.askForLink();

  expect(answer.status).toBe(200);
  expect(sent).toHaveLength(0);
  sendIt();
  await Promise.all(later);
  expect(sent).toHaveLength(1);
});

it("T19: a failed email doesn't change the answer", async () => {
  await createTestAuth(server.core).createUser();
  const web = createTestAuth(server.core, {
    sendPasswordEmail: () => Promise.reject(new Error("The queue is down")),
  });

  const known = await web.askForLink();
  const unknown = await web.askForLink("nobody@example.com");

  expect(known.status).toBe(200);
  expect(await known.text()).toBe(await unknown.text());
});

it("T20: a new password signs out every device, and the link works once", async () => {
  const web = createTestAuth(server.core);
  await web.createUser();
  const laptop = await web.startSession();
  const phone = await web.startSession();
  expect(await web.hasSession(laptop)).toBe(true);
  expect(await web.hasSession(phone)).toBe(true);

  await web.askForLink();
  const token = web.lastToken();
  const first = await web.send("/reset-password", {
    token,
    newPassword: "a new password",
  });
  const second = await web.send("/reset-password", {
    token,
    newPassword: "another password",
  });

  expect(first.status).toBe(200);
  expect(second.status).toBe(400);
  expect(await web.hasSession(laptop)).toBe(false);
  expect(await web.hasSession(phone)).toBe(false);
  expect(await server.core.db.$count(sessions)).toBe(0);
  expect((await web.signIn(PASSWORD)).status).toBe(401);
  expect((await web.signIn("another password")).status).toBe(401);
  expect((await web.signIn("a new password")).status).toBe(200);
});

it("a reset link stops working after an hour", async () => {
  const web = createTestAuth(server.core);
  await web.createUser();
  await web.askForLink();

  const [saved] = await server.core.db.select().from(verifications);
  const minutes = ((saved?.expiresAt.getTime() ?? 0) - Date.now()) / 60_000;
  expect(minutes).toBeGreaterThan(58);
  expect(minutes).toBeLessThanOrEqual(60);

  await server.core.db
    .update(verifications)
    .set({ expiresAt: new Date(Date.now() - 1000) });
  const answer = await web.send("/reset-password", {
    token: web.lastToken(),
    newPassword: "a new password",
  });
  expect(answer.status).toBe(400);
});

it("Better Auth saves only the hash of a reset link's token", async () => {
  const web = createTestAuth(server.core);
  await web.createUser();
  await web.askForLink();

  const saved = await server.core.db.select().from(verifications);

  expect(saved).toHaveLength(1);
  expect(JSON.stringify(saved)).not.toContain(web.lastToken());
});

it("T21: two dashboard servers share one count of sign-in attempts", async () => {
  await createTestAuth(server.core).createUser();
  const servers = [
    createTestAuth(server.core, { limited: true }),
    createTestAuth(server.core, { limited: true }),
  ] as const;

  const statuses: number[] = [];
  for (const turn of [0, 1, 0, 1, 0] as const) {
    statuses.push((await servers[turn].signIn("not the password")).status);
  }
  expect(statuses).toEqual([401, 401, 401, 401, 401]);
  // Both servers run in this process here, so shared memory would pass too. The count has to be in
  // the one place that real servers share.
  expect(await server.core.db.select().from(authRateLimits)).toMatchObject([
    { key: expect.stringContaining("/sign-in/email"), count: 5 },
  ]);

  // Five tries a minute. Neither server saw five itself, and the right password doesn't help.
  expect((await servers[1].signIn()).status).toBe(429);
  expect((await servers[0].signIn()).status).toBe(429);
});
