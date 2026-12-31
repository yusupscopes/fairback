/** "pay_3f8a12c70b…" becomes "pay_3f8a12c7". The start of our IDs is random, so it is enough. */
export const shortId = (id: string) => id.replace(/^([a-z]+_.{8}).+$/, "$1");

/** Stripe's IDs start with the time, so events of the same moment only differ at the end. */
export const shortStripeId = (id: string) =>
  id.replace(/^([a-z]+_).+(.{8})$/, "$1…$2");
