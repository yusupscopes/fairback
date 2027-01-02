import type { Db } from "./client";
import { type OrderItem, orders, payments, timelineEvents } from "./schema";

const ORDERS = 200;
const CUSTOMERS = 80;
const DAY = 24 * 60 * 60 * 1000;
const HOUR = DAY / 24;
const MINUTE = HOUR / 60;

/** Prices in cents. Some are above the automatic limit of $50. */
const products = [
  ["mug-blue", "Blue mug", 1800],
  ["tea-towel", "Linen tea towel", 1250],
  ["candle", "Beeswax candle", 2200],
  ["notebook", "Dotted notebook", 1490],
  ["water-bottle", "Steel water bottle", 2900],
  ["cutting-board", "Oak cutting board", 4200],
  ["apron", "Canvas apron", 3600],
  ["french-press", "French press", 4800],
  ["desk-lamp", "Desk lamp", 6900],
  ["throw", "Wool throw", 8900],
  ["kettle", "Electric kettle", 7450],
  ["blender", "Blender", 14900],
  ["headphones", "Headphones", 22000],
  ["chair", "Reading chair", 31250],
] as const;

/** The same numbers from 0 up to 1 every time (mulberry32). */
function createRandom(start: number) {
  let state = start;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Adds 200 orders with payments at the fake provider. IDs and amounts are always the same. Dates
 * count back from the start of today, so there is always an order inside each window of the refund
 * policy. Rows that exist already stay as they are.
 */
export async function seed(db: Db, now = new Date()): Promise<void> {
  const random = createRandom(20261228);
  const below = (max: number) => Math.floor(random() * max);
  const today = Math.floor(now.getTime() / DAY) * DAY;
  const rows = Array.from({ length: ORDERS }, (_, index) =>
    createOrder(index, today, below),
  );

  await db.transaction(async (tx) => {
    await tx
      .insert(orders)
      .values(rows.map((row) => row.order))
      .onConflictDoNothing();
    const added = await tx
      .insert(payments)
      .values(rows.map((row) => row.payment))
      .onConflictDoNothing()
      .returning();
    if (added.length === 0) return;
    await tx.insert(timelineEvents).values(
      added.flatMap((payment) => {
        const event = (
          status: string,
          createdAt: Date,
          actor: "api" | "webhook",
        ) => ({
          paymentId: payment.id,
          type: `payment.${status}`,
          actor,
          createdAt,
        });
        return [
          event("created", payment.createdAt, "api"),
          event("pending", payment.createdAt, "api"),
          event(payment.status, payment.updatedAt, "webhook"),
        ];
      }),
    );
  });
}

function createOrder(
  index: number,
  today: number,
  below: (max: number) => number,
) {
  const orderId = `ord_${10_001 + index}`;
  const customerId = `cust_${10_001 + below(CUSTOMERS)}`;
  const items = Array.from({ length: 1 + below(3) }, (): OrderItem => {
    const [sku, name, amount] = products[below(products.length)] ?? products[0];
    return { sku, name, amount, final_sale: false };
  });
  // The same item can't be on final sale and not.
  if (below(8) === 0) for (const item of items) item.final_sale = true;
  const shippingFee = [0, 500, 850][below(3)] ?? 0;
  const amount = items.reduce((sum, item) => sum + item.amount, shippingFee);

  const isPaid = below(100) < 93;
  const isDelivered = isPaid && below(100) < 88;
  // Up to 45 days ago, so about a third falls into each window of the policy.
  const deliveredAt = today - below(45) * DAY - (4 + below(8)) * HOUR;
  const shippedAt = deliveredAt - (2 + below(4)) * DAY;
  const createdAt = shippedAt - DAY - below(24 * 60) * MINUTE;
  const endedAt = createdAt + (2 + below(20)) * MINUTE;
  const unpaid = below(2) === 0 ? ("failed" as const) : ("expired" as const);

  const paymentKey = Array.from({ length: 32 }, () =>
    below(16).toString(16),
  ).join("");
  const id = `pay_${paymentKey}`;
  return {
    order: {
      id: orderId,
      customerId,
      currency: "USD" as const,
      items,
      shippingFee,
      shippedAt: isPaid ? new Date(shippedAt) : null,
      deliveredAt: isDelivered ? new Date(deliveredAt) : null,
      createdAt: new Date(createdAt),
      updatedAt: new Date(createdAt),
    },
    payment: {
      id,
      provider: "fake" as const,
      status: isPaid ? ("succeeded" as const) : unpaid,
      amount,
      currency: "USD" as const,
      orderId,
      customerId,
      description: `Order ${orderId}`,
      successUrl: "https://shop.example/thanks",
      cancelUrl: "https://shop.example/cart",
      providerSessionId: `cs_fake_${id}`,
      // The fake provider reads the amount from here, because it has never seen this payment.
      providerPaymentId: isPaid ? `pi_fake_seed_${amount}_${paymentKey}` : null,
      failureCode: !isPaid && unpaid === "failed" ? "card_declined" : null,
      succeededAt: isPaid ? new Date(endedAt) : null,
      createdAt: new Date(createdAt),
      updatedAt: new Date(endedAt),
    },
  };
}
