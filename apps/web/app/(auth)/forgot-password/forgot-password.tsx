"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { emailForm } from "@workspace/db/validation";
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
import { AuthCard, linkStyle } from "../auth-card";
import { Problem } from "../problem";

const backToSignIn = (
  <Link href="/sign-in" className={linkStyle}>
    Back to sign in
  </Link>
);

export function ForgotPassword() {
  const [isSent, setIsSent] = useState(false);
  const [problem, setProblem] = useState<{ title: string; text: string }>();
  const { register, handleSubmit, formState, reset } = useForm({
    resolver: zodResolver(emailForm),
    defaultValues: { email: "" },
  });

  const send = handleSubmit(async ({ email }) => {
    const answer = await postAuth("/request-password-reset", {
      email,
      redirectTo: "/reset-password",
    });
    if (answer === "ok") {
      setProblem(undefined);
      setIsSent(true);
    } else {
      setProblem(
        authProblems[answer === "too_many" ? "too_many" : "no_answer"],
      );
    }
  });

  if (isSent) {
    return (
      <AuthCard
        title="Check your email"
        description="If that email has an account, a reset link is on its way."
        below={backToSignIn}
      >
        <Alert role="status">
          <AlertTitle>The link works for 1 hour</AlertTitle>
          <AlertDescription className="text-[13px]">
            Can’t find it? Look in your spam folder.
          </AlertDescription>
        </Alert>
        <Button
          variant="outline"
          onClick={() => {
            reset();
            setIsSent(false);
          }}
        >
          Try another email
        </Button>
      </AuthCard>
    );
  }

  return (
    <AuthCard
      title="Forgot your password?"
      description="We’ll email you a link to set a new one."
      below={backToSignIn}
    >
      <form method="post" onSubmit={send} noValidate className="grid gap-6">
        {problem && <Problem {...problem} />}
        <TextField
          id="email"
          label="Email"
          type="email"
          autoComplete="username"
          error={formState.errors.email?.message}
          {...register("email")}
        />
        <Button type="submit" disabled={formState.isSubmitting}>
          Send reset link
        </Button>
      </form>
    </AuthCard>
  );
}
