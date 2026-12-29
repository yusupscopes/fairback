import { createApiKey, type ProviderName } from "@workspace/core";
import { createTestCore } from "@workspace/core/testing";
import { createApp } from "./app";

/** Reads a JSON answer without its type, because the tests check its content. */
// biome-ignore lint/suspicious/noExplicitAny: see above
export const readJson = (response: Response): Promise<any> => response.json();

/** The API with a real Postgres, the fake provider and one API key. */
export async function createTestApi(provider?: ProviderName) {
  const test = await createTestCore(provider);
  const app = createApp(test.core);
  const { id: apiKeyId, key } = await createApiKey(test.core.db, "test");

  /** Sends JSON with the API key. Pass a string to send it as it is. */
  const send = (
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) =>
    app.request(path, {
      method,
      headers: {
        authorization: `Bearer ${key}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...headers,
      },
      body:
        body === undefined || typeof body === "string"
          ? body
          : JSON.stringify(body),
    });

  return { ...test, app, apiKeyId, key, send };
}

export type TestApi = Awaited<ReturnType<typeof createTestApi>>;
