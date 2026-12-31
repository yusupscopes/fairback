"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { newPasswordForm, PASSWORD_LENGTH } from "@workspace/db/validation";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@workspace/ui/components/alert";
import { Button } from "@workspace/ui/components/button";
import Link from "next/link";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { TextField } from "@/components/text-field";
import { authProblems, postAuth } from "@/lib/auth-request";
import { AuthCard } from "../auth-card";
import { Problem } from "../problem";

const LinkExpired = () => (
  <AuthCard title="Set your password">
    <Alert variant="destructive">
      <AlertTitle>This link has expired</AlertTitle>
      <AlertDescription className="text-[13px]">
        A link works once, for 1 hour.{" "}
        <Link href="/forgot-password">Ask for a new one</Link>.
      </AlertDescription>
    </Alert>
  </AuthCard>
);

export function ResetPassword({ token }: { token?: string }) {
  const [isExpired, setIsExpired] = useState(token === undefined);
  const [problem, setProblem] = useState<{ title: string; text: string }>();
  const { register, handleSubmit, formState } = useForm({
    resolver: zodResolver(newPasswordForm),
    defaultValues: { newPassword: "" },
  });
  if (isExpired || token === undefined) return <LinkExpired />;

  const save = handleSubmit(async ({ newPassword }) => {
    const answer = await postAuth("/reset-password", { token, newPassword });
    if (answer === "ok") window.location.assign("/sign-in?password=saved");
    else if (answer === "refused") setIsExpired(true);
    else setProblem(authProblems[answer]);
  });

  return (
    <AuthCard
      title="Set your password"
      description="This signs you out on all devices."
    >
      <form method="post" onSubmit={save} noValidate className="grid gap-6">
        {problem && <Problem {...problem} />}
        <TextField
          id="new-password"
          label="New password"
          type="password"
          autoComplete="new-password"
          hint={`At least ${PASSWORD_LENGTH.min} characters.`}
          error={formState.errors.newPassword?.message}
          {...register("newPassword")}
        />
        <Button type="submit" disabled={formState.isSubmitting}>
          Set password
        </Button>
      </form>
    </AuthCard>
  );
}
