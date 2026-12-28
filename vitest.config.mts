import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  resolve: {
    tsconfigPaths: true,
    // Tests run outside Next.js, where "server-only" always throws.
    alias: {
      "server-only": `${import.meta.dirname}/apps/web/node_modules/server-only/empty.js`,
    },
  },
  test: {
    include: ["{apps,packages}/**/*.test.ts"],
    globalSetup: "./vitest.global-setup.ts",
    passWithNoTests: true,
  },
});
