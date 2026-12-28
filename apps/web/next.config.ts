import { join } from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: ["@workspace/ui", "@workspace/core", "@workspace/db"],
  // The Docker image only needs the files Next.js traces, also from packages/.
  output: "standalone",
  outputFileTracingRoot: join(import.meta.dirname, "../.."),
};

export default nextConfig;
