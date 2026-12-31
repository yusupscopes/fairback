import { expect, it } from "vitest";
import { shortId, shortStripeId } from "./ids";

it("shows the start of our IDs, because it is random", () => {
  expect(shortId("pay_3f8a12c70b5d4e6f")).toBe("pay_3f8a12c7");
  expect(shortId("ref_1")).toBe("ref_1");
});

it("shows the end of Stripe's IDs, because the start is the time", () => {
  expect(shortStripeId("evt_1QabcdefGHIJKLMNopqrstuv")).toBe("evt_…opqrstuv");
  expect(shortStripeId("evt_1")).toBe("evt_1");
});
