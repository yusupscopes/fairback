import type { Currency, PaymentProvider, ProviderName } from "./types";

export { createFakeProvider, type FakeProvider } from "./fake";
export { createStripeProvider } from "./stripe";
export * from "./types";

/** Which provider takes payments in each currency. The caller never chooses. */
const providerForCurrency: Record<Currency, ProviderName> = { USD: "stripe" };

/** Tests pass their own `routes`, to send payments to the fake provider. */
export function createProviders(
  loaded: PaymentProvider[],
  routes = providerForCurrency,
) {
  const get = (name: ProviderName) => {
    const provider = loaded.find((item) => item.name === name);
    if (!provider) throw new Error(`The provider "${name}" is not loaded`);
    return provider;
  };
  return { get, forCurrency: (currency: Currency) => get(routes[currency]) };
}

export type Providers = ReturnType<typeof createProviders>;
