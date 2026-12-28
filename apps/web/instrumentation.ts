/** Next.js runs this once, before the server takes requests. */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { baseEnv, loadEnv } = await import("@workspace/core/env");
    loadEnv(baseEnv);
  }
}
