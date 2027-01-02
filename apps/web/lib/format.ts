export const formatMs = (ms: number) =>
  ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;

/** What the model cost, in dollars. It is often less than a cent. */
export function formatCost(dollars: string) {
  const cost = Number(dollars);
  return `$${cost > 0 && cost < 0.001 ? cost.toFixed(5) : cost.toFixed(3)}`;
}
