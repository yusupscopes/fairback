"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { signInForm } from "@workspace/db/validation";
import { Alert, AlertTitle } from "@workspace/ui/components/alert";
import { Button } from "@workspace/ui/components/button";
import Link from "next/link";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { TextField } from "@/components/text-field";
import { authProblems, postAuth } from "@/lib/auth-request";
import { linkStyle } from "../auth-card";
import { Problem } from "../problem";

/** The same text for both, so it never shows which emails have an account. */
const refused = {
  title: "Wrong email or password",
  text: "Try again, or reset your password.",
};

export function SignInForm({
  next,
  hasNewPassword,
}: {
  /** Already checked by `safeNext()`. */
  next: string;
  hasNewPassword: boolean;
}) {
  const [problem, setProblem] = useState<{ title: string; text: string }>();
  const { register, handleSubmit, formState, resetField, setFocus } = useForm({
    resolver: zodResolver(signInForm),
    defaultValues: { email: "", password: "" },
  });
  const { errors, isSubmitting, isSubmitSuccessful } = formState;

  const signIn = handleSubmit(async (input) => {
    const answer = await postAuth("/sign-in/email", input);
    if (answer === "ok") {
      setProblem(undefined);
      window.location.assign(next);
      return;
    }
    setProblem(answer === "refused" ? refused : authProblems[answer]);
    resetField("password");
    setFocus("password");
  });

  return (
    <form method="post" onSubmit={signIn} noValidate className="grid gap-6">
      {problem ? (
        <Problem {...problem} />
      ) : (
        hasNewPassword && (
          <Alert role="status">
            <AlertTitle>
              Password saved. Sign in with your new password.
            </AlertTitle>
          </Alert>
        )
      )}
      <TextField
        id="email"
        label="Email"
        type="email"
        autoComplete="username"
        error={errors.email?.message}
        {...register("email")}
      />
      <TextField
        id="password"
        label="Password"
        type="password"
        autoComplete="current-password"
        error={errors.password?.message}
        {...register("password")}
      />
      <Link
        href="/forgot-password"
        className={`${linkStyle} -mt-4 justify-self-start`}
      >
        Forgot password?
      </Link>
      <Button
        type="submit"
        disabled={isSubmitting || (isSubmitSuccessful && !problem)}
      >
        Sign in
      </Button>
    </form>
  );
}
