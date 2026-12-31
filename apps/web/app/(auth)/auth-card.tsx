import type * as React from "react";

/** The card of the sign-in and password pages, with one line under it. */
export function AuthCard({
  title,
  description,
  children,
  below,
}: {
  title: string;
  description?: string;
  children: React.ReactNode;
  below?: React.ReactNode;
}) {
  return (
    <>
      <div className="flex w-full max-w-96 flex-col gap-6 rounded-lg border bg-card p-6 text-card-foreground shadow-sm">
        <div className="flex flex-col gap-1">
          <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
          {description && (
            <p className="text-muted-foreground">{description}</p>
          )}
        </div>
        {children}
      </div>
      {below && (
        <p className="text-center text-xs text-muted-foreground">{below}</p>
      )}
    </>
  );
}

export const linkStyle =
  "rounded-sm text-xs text-primary underline underline-offset-3";
