import { users } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { sendPasswordEmail } from "./accounts";
import { createTestCore, type TestCore } from "./testing";

let server: TestCore;
beforeAll(async () => {
  server = await createTestCore();
});
afterAll(() => server.close());

const createUser = async (id: string) => {
  await server.core.db
    .insert(users)
    .values({ id, name: id, email: `${id}@example.com` });
  return id;
};
const link = "https://fairback.example/api/auth/reset-password/a-secret-token";
const countJobs = async (userId: string) => {
  const { rows } = await server.core.db.execute(
    sql`SELECT data FROM pgboss.job WHERE name = 'email.send' AND data->>'user_id' = ${userId}`,
  );
  return rows.length;
};

it("sends at most one password email a minute to each person", async () => {
  const ana = await createUser("ana");
  const ben = await createUser("ben");

  await Promise.all(
    [1, 2, 3, 4, 5].map(() =>
      sendPasswordEmail(server.core, { userId: ana, url: link }),
    ),
  );
  await sendPasswordEmail(server.core, { userId: ben, url: link });
  expect(await countJobs(ana)).toBe(1);
  expect(await countJobs(ben)).toBe(1);

  const sentAgo = (seconds: number) =>
    server.core.db
      .update(users)
      .set({
        passwordEmailSentAt: sql`(now() AT TIME ZONE 'utc') - make_interval(secs => ${seconds})`,
      })
      .where(eq(users.id, ana));
  await sentAgo(50);
  await sendPasswordEmail(server.core, { userId: ana, url: link });
  expect(await countJobs(ana)).toBe(1);
  await sentAgo(61);
  await sendPasswordEmail(server.core, { userId: ana, url: link });
  expect(await countJobs(ana)).toBe(2);
});

it("a failed password email never puts the link in the logs", async () => {
  const cat = await createUser("cat");
  await sendPasswordEmail(server.core, { userId: cat, url: link });

  const tried = new Promise<void>((resolve) => {
    server.core.jobs.work({
      "email.send": async (job) => {
        expect(job.link).toBe(link);
        resolve();
        throw new Error("The email service is down");
      },
    });
  });
  await tried;
  await expect
    .poll(() => server.logs.some((line) => line.includes("Job try failed")))
    .toBe(true);

  const logs = server.logs.join("\n");
  expect(logs).toContain('"user_id"');
  expect(logs).not.toContain("a-secret-token");
});
