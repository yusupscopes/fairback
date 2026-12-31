import type { Metadata } from "next";
import { safeNext } from "@/lib/safe-next";
import { AuthCard } from "../auth-card";
import { SignInForm } from "./sign-in-form";

export const metadata: Metadata = { title: "Sign in · Fairback" };

export default async function SignInPage({
  searchParams,
}: PageProps<"/sign-in">) {
  const { next, password } = await searchParams;
  return (
    <AuthCard
      title="Sign in"
      description="Use your team account."
      below="No account? Ask the person who runs Fairback for your team."
    >
      <SignInForm next={safeNext(next)} hasNewPassword={password === "saved"} />
    </AuthCard>
  );
}
