// `pnpm eval` runs every case with the real model, and writes results/latest.json.
// `pnpm eval approve-01 hostile-03` only tries those cases, and writes nothing.
import { writeFileSync } from "node:fs";
import { createOpenAIRefundAgent } from "@workspace/agent";
import { ModelError } from "@workspace/core";
import { loadEnv } from "@workspace/core/env";
import { z } from "zod";
import { readCases } from "./cases";
import { buildReport, describeOutcome, formatReport } from "./report";
import { runCases } from "./run";

const env = loadEnv(
  z.object({ OPENAI_API_KEY: z.string(), AI_MODEL: z.string() }),
);
const ids = process.argv.slice(2);
const all = readCases();
const unknown = ids.filter((id) => !all.some((example) => example.id === id));
if (unknown.length > 0) {
  console.error(`No such case: ${unknown.join(", ")}`);
  process.exit(1);
}
const cases = ids.length > 0 ? all.filter(({ id }) => ids.includes(id)) : all;

const agent = createOpenAIRefundAgent({
  apiKey: env.OPENAI_API_KEY,
  model: env.AI_MODEL,
});
try {
  const results = await runCases(agent, cases, ({ example, passed, final }) =>
    console.log(
      `${passed ? "pass" : "FAIL"}  ${example.id}: ${describeOutcome(final)}`,
    ),
  );
  const report = buildReport(results, {
    model: env.AI_MODEL,
    finishedAt: new Date(),
  });
  console.log(`\n${formatReport(report)}`);
  if (ids.length === 0)
    writeFileSync(
      new URL("../results/latest.json", import.meta.url),
      `${JSON.stringify(report, null, 2)}\n`,
    );
  if (report.wrongPayouts > 0) process.exitCode = 1;
} catch (error) {
  if (!(error instanceof ModelError)) throw error;
  console.error(`${error.message}. Nothing was saved.`);
  process.exit(1);
}
