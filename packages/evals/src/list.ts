// Prints every eval case for a person to review: `pnpm eval:list`.
import { formatDollars } from "@workspace/core/money";
import { readCases } from "./cases";
import { type Group, groupNames } from "./groups";

let group: Group | undefined;
for (const example of readCases()) {
  if (example.group !== group) {
    group = example.group;
    console.log(`\n=== ${groupNames[group]} ===`);
  }
  const { order, expected } = example;
  const amount =
    expected.amount > 0 ? ` ${formatDollars(expected.amount)}` : "";
  console.log(`\n${example.id}: ${expected.decision.toUpperCase()}${amount}`);
  console.log(
    `  Message: ${example.message.replaceAll("\n", "\n           ")}`,
  );
  if (order) {
    const items = order.items.map(
      ({ name, amount, final_sale }) =>
        `${name} ${formatDollars(amount)}${final_sale ? " (final sale)" : ""}`,
    );
    console.log(
      `  Order:   ${items.join(", ")}; shipping ${formatDollars(order.shipping_fee)}; delivered ${order.delivered_days_ago} days ago`,
    );
  } else {
    console.log("  Order:   belongs to another customer");
  }
  console.log(`  Why:     ${example.why}`);
}
