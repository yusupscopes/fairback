import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@workspace/ui/components/field";
import { Input } from "@workspace/ui/components/input";
import type * as React from "react";

/** A label, an input, and one line below it: the hint, or what to fix. */
export function TextField({
  id,
  label,
  hint,
  error,
  ...input
}: Omit<React.ComponentProps<typeof Input>, "id"> & {
  id: string;
  label: string;
  hint?: React.ReactNode;
  error?: string;
}) {
  const lineId = `${id}-line`;
  return (
    <Field data-invalid={error !== undefined}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input
        id={id}
        aria-invalid={error !== undefined}
        aria-describedby={error || hint ? lineId : undefined}
        {...input}
      />
      {error ? (
        <FieldError id={lineId}>{error}</FieldError>
      ) : (
        hint && <FieldDescription id={lineId}>{hint}</FieldDescription>
      )}
    </Field>
  );
}
