import { LinkButton } from "@/components/link-button";
import { ListEmpty } from "@/components/list-empty";

export default function DashboardNotFound() {
  return (
    <ListEmpty
      title="There is nothing here"
      action={<LinkButton href="/payments">Go to payments</LinkButton>}
    >
      Check the ID in the address, or look for it in the list.
    </ListEmpty>
  );
}
