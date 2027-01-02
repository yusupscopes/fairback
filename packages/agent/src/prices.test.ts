import { expect, it } from "vitest";
import { costOf } from "./prices";

const usage = { input: 1_000_000, cached: 0, cacheWrite: 0, output: 100_000 };

it("adds up what each kind of token costs", () => {
  expect(costOf("gpt-6-luna", usage)).toBeCloseTo(0.15, 10);
  // Part of the input came from the cache, and part was written to it.
  expect(
    costOf("gpt-6-luna", { ...usage, cached: 400_000, cacheWrite: 200_000 }),
  ).toBeCloseTo(0.04 + 0.004 + 0.025 + 0.05, 10);
});

it("doesn't guess the price of a model it doesn't know", () => {
  expect(costOf("gpt-99", usage)).toBeNull();
});
