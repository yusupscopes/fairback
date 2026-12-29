import { createCore } from "@workspace/core";
import { baseEnv, loadEnv } from "@workspace/core/env";
import { createDeadHandlers, createHandlers } from "./handlers";

const core = await createCore("worker", loadEnv(baseEnv));
await core.jobs.work(createHandlers(core), createDeadHandlers(core));
core.logger.info("Worker ready");
