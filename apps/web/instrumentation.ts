/** Next.js runs this once, before the server takes requests. */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { loadEnv } = await import("@workspace/core/env");
    const { webEnv } = await import("./lib/env");
    loadEnv(webEnv);
  }
}
