import { describe, expect, it } from "vitest";
import { hrefOf, readNumber, readOneOf, readText } from "./search-params";

describe("readText", () => {
  it("trims the text, and cuts off a very long one", () => {
    expect(readText("  order_1 ")).toBe("order_1");
    expect(readText("a".repeat(300))).toHaveLength(255);
  });

  it.each([
    undefined,
    "",
    "   ",
    ["a", "b"],
    "a\u0000b",
  ])("ignores %j", (value) => {
    expect(readText(value)).toBeUndefined();
  });
});

describe("readNumber", () => {
  it("reads a whole number above zero", () => {
    expect(readNumber("42")).toBe(42);
  });

  it.each([
    undefined,
    "",
    "0",
    "-1",
    "1.5",
    "abc",
    "99999999999999999999",
    ["1", "2"],
  ])("ignores %j", (value) => {
    expect(readNumber(value)).toBeUndefined();
  });
});

describe("readOneOf", () => {
  it("only takes a word from the list", () => {
    const words = ["paid", "failed"] as const;
    expect(readOneOf("paid", words)).toBe("paid");
    expect(readOneOf("PAID", words)).toBeUndefined();
    expect(readOneOf(["paid"], words)).toBeUndefined();
    expect(readOneOf(undefined, words)).toBeUndefined();
  });
});

describe("hrefOf", () => {
  it("leaves out empty fields, and the ? when nothing is left", () => {
    expect(hrefOf("/payments", { status: "paid", older: 7 })).toBe(
      "/payments?status=paid&older=7",
    );
    expect(hrefOf("/payments", { a: "", b: null, c: undefined })).toBe(
      "/payments",
    );
  });

  it("escapes text that has a meaning in a URL", () => {
    expect(hrefOf("/payments", { search: "a&status=failed#x" })).toBe(
      "/payments?search=a%26status%3Dfailed%23x",
    );
  });
});
