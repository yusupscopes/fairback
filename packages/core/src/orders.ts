import { orders } from "@workspace/db";
import type { Core } from "./context";

export type Order = typeof orders.$inferSelect;
export type OrderFacts = Omit<Order, "createdAt" | "updatedAt">;

/** Creates an order, or replaces the facts of an existing one. */
export async function saveOrder(
  { db }: Pick<Core, "db">,
  order: OrderFacts,
): Promise<Order> {
  const { id, ...facts } = order;
  const [saved] = await db
    .insert(orders)
    .values(order)
    .onConflictDoUpdate({ target: orders.id, set: facts })
    .returning();
  if (!saved) throw new Error("The order wasn't saved");
  return saved;
}
