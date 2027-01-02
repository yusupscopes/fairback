/**
 * Dollars for a million tokens, at the standard speed and for less than 272,000 input tokens.
 * Read on 31 December 2026 from https://developers.openai.com/api/docs/pricing
 */
const prices: Record<string, Price> = {
  "gpt-6-luna": { input: 0.1, cached: 0.01, cacheWrite: 0.125, output: 0.5 },
  "gpt-6.1-terra": { input: 1, cached: 0.05, cacheWrite: 1.25, output: 5 },
  "gpt-6.2-sol": { input: 2, cached: 0.1, cacheWrite: 2.5, output: 10 },
};
type Price = Record<"input" | "cached" | "cacheWrite" | "output", number>;

/** `input` is all input tokens. `cached` and `cacheWrite` are parts of it with their own price. */
export type Tokens = Price;

/** What a run cost in dollars. Null for a model without a price here, so nobody sees a guess. */
export function costOf(model: string, tokens: Tokens): number | null {
  const price = prices[model];
  if (!price) return null;
  const { input, cached, cacheWrite, output } = tokens;
  const total =
    (input - cached - cacheWrite) * price.input +
    cached * price.cached +
    cacheWrite * price.cacheWrite +
    output * price.output;
  return total / 1_000_000;
}
