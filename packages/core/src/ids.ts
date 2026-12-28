import { randomBytes } from "node:crypto";

/** Payments, refunds, refund requests, API keys and API requests. */
export type IdPrefix = "pay" | "ref" | "rr" | "key" | "req";

/** A new ID such as `pay_0f8c…`: the prefix and 32 hex characters. */
export const newId = (prefix: IdPrefix) =>
  `${prefix}_${randomBytes(16).toString("hex")}`;
