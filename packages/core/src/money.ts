/** 125000 is "$1,250.00". Whole numbers only, so nothing is ever rounded. */
export const formatDollars = (cents: number) =>
  `$${Math.trunc(cents / 100).toLocaleString("en-US")}.${String(cents % 100).padStart(2, "0")}`;
