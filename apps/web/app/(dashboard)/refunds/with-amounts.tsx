import { Mono } from "@/components/page";

/** Our own sentences, such as "Above the $50.00 automatic limit", with the amounts in mono. */
export const WithAmounts = ({ children }: { children: string }) =>
  children.split(/(\$[\d,]+\.\d{2})/).map((part, index) =>
    // Every second part is an amount.
    index % 2 === 1 ? <Mono key={`${index}-${part}`}>{part}</Mono> : part,
  );
