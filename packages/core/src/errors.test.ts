import { expect, it, vi } from "vitest";

/** What Next.js does in a production build: the same code, loaded twice in one process. */
async function loadCopy() {
  vi.resetModules();
  const [errors, providers] = await Promise.all([
    import("./errors"),
    import("./providers/types"),
  ]);
  return { ...errors, ...providers };
}

it("recognises an error from another copy of this package", async () => {
  const a = await loadCopy();
  const b = await loadCopy();
  expect(a.FairbackError).not.toBe(b.FairbackError);

  expect(new a.FairbackError("not_found", "No")).toBeInstanceOf(
    b.FairbackError,
  );
  expect(new a.ProviderRejectedError("no")).toBeInstanceOf(
    b.ProviderRejectedError,
  );
  // A wrong key is also an unclear answer, but not the other way around.
  expect(new a.ProviderSetupError("key")).toBeInstanceOf(b.ProviderSetupError);
  expect(new a.ProviderSetupError("key")).toBeInstanceOf(
    b.ProviderUnclearError,
  );
  expect(new a.ProviderUnclearError("?")).not.toBeInstanceOf(
    b.ProviderSetupError,
  );
});

it("still tells our errors apart, and from everything else", async () => {
  const { FairbackError, ProviderRejectedError, ProviderUnclearError } =
    await loadCopy();
  const rejected = new ProviderRejectedError("no");
  expect(rejected).toBeInstanceOf(Error);
  expect(rejected).not.toBeInstanceOf(ProviderUnclearError);
  expect(rejected).not.toBeInstanceOf(FairbackError);
  for (const other of [new Error("no"), { name: "FairbackError" }, "no", null])
    expect(other instanceof FairbackError).toBe(false);
});
