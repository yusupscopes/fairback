import { Logo } from "@/components/logo";

export default function Page() {
  return (
    <main className="flex min-h-svh flex-col gap-4 p-8">
      <Logo />
      <p className="text-muted-foreground">
        A payment API and dashboard that never charges or refunds twice.
      </p>
    </main>
  );
}
