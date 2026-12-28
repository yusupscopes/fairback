import { orders } from "@workspace/db";
import { getTableColumns, sql } from "drizzle-orm";
import type { Core } from "./context";

export type Order = typeof orders.$inferSelect;
export type OrderFacts = Omit<Order, "createdAt" | "updatedAt">;

/** Creates an order, or replaces the facts of an existing one. */
export async function saveOrder(
  { db }: Pick<Core, "db">,
  order: OrderFacts,
): Promise<{ order: Order; created: boolean }> {
  const { id, ...facts } = order;
  const [saved] = await db
    .insert(orders)
    .values(order)
    .onConflictDoUpdate({ target: orders.id, set: facts })
    .returning({
      ...getTableColumns(orders),
      // Postgres sets xmax only on a row that already existed.
      created: sql<boolean>`xmax = 0`,
    });
  if (!saved) throw new Error("The order wasn't saved");
  const { created, ...savedOrder } = saved;
  return { order: savedOrder, created };
}
