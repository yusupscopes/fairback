import { expect, it } from "vitest";
import { formatCost, formatMs } from "./format";

it("writes times and costs", () => {
  expect([0, 240, 999, 1000, 1940].map(formatMs)).toEqual([
    "0 ms",
    "240 ms",
    "999 ms",
    "1.0 s",
    "1.9 s",
  ]);
  expect(
    ["0.014000", "0.000412", "1.250000", "0.000000"].map(formatCost),
  ).toEqual(["$0.014", "$0.00041", "$1.250", "$0.000"]);
});
