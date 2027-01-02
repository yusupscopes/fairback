import latest from "../results/latest.json" with { type: "json" };
import { reportSchema } from "./report";

/** The report of the last full `pnpm eval`. Null if there was none yet. */
export const latestReport = reportSchema.nullable().parse(latest);
