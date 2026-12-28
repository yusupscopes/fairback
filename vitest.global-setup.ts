import { PostgreSqlContainer } from "@testcontainers/postgresql";
import type { TestProject } from "vitest/node";
import { runMigrations } from "./packages/db/src/migrate";
// Brings in the types of the values that `provide` accepts.
import type {} from "./packages/db/src/testing";

const templateDatabase = "fairback_template";

/** Starts one real Postgres and migrates a template. Each test file copies that template. */
export default async function setup(project: TestProject) {
  const container = await new PostgreSqlContainer("postgres:17-alpine")
    .withDatabase(templateDatabase)
    .start();

  await runMigrations(container.getConnectionUri());

  const url = new URL(container.getConnectionUri());
  url.pathname = "/postgres";
  project.provide("postgresUrl", url.href);
  project.provide("templateDatabase", templateDatabase);

  return async () => {
    await container.stop();
  };
}
