import { createCore } from "@workspace/core";
import { baseEnv, loadEnv } from "@workspace/core/env";
import { createHandlers } from "./handlers";

const core = await createCore("worker", loadEnv(baseEnv));
await core.jobs.work(createHandlers(core));
core.logger.info("Worker ready");
