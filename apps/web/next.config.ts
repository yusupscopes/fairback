import { existsSync } from "node:fs";
import { join } from "node:path";
import type { NextConfig } from "next";

const root = join(import.meta.dirname, "../..");

// Next.js only looks for .env in this folder, but all apps share the one in the root.
const envFile = join(root, ".env");
if (process.env.NODE_ENV === "development" && existsSync(envFile)) {
  process.loadEnvFile(envFile);
}

const nextConfig: NextConfig = {
  transpilePackages: [
    "@workspace/ui",
    "@workspace/core",
    "@workspace/db",
    "@workspace/evals",
  ],
  // The Docker image only needs the files Next.js traces, also from packages/.
  output: "standalone",
  outputFileTracingRoot: root,
  poweredByHeader: false,
  // No other site may show the dashboard in a frame, and trick someone into a click on Refund.
  headers: () => [
    {
      source: "/:path*",
      headers: [
        { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
      ],
    },
  ],
};

export default nextConfig;
