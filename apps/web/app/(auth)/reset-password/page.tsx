import type { Metadata } from "next";
import { ResetPassword } from "./reset-password";

export const metadata: Metadata = { title: "Set your password · Fairback" };

/** Better Auth sends people here with a `token`, or without one if the link is too old. */
export default async function ResetPasswordPage({
  searchParams,
}: PageProps<"/reset-password">) {
  const { token } = await searchParams;
  return (
    <ResetPassword token={typeof token === "string" ? token : undefined} />
  );
}
