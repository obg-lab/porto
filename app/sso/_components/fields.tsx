"use client";

// The labelled fields of these forms. Each has the id that the error summary links to.
import { Field, FieldDescription, FieldError, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { PasswordInput, PasswordInputControl } from "@ui-sdk/react/password-input";
import type { ComponentProps } from "react";
import styles from "../mfa/_components/mfa.module.css";

type Shared = { name: string; label: string; error?: string; hint?: string };

export function TextField({ name, label, error, hint, className, ...input }: Shared & ComponentProps<typeof Input>) {
  return (
    <Field name={name} invalid={Boolean(error)} className={styles.field}>
      <FieldLabel>{label}</FieldLabel>
      <Input id={`campo-${name}`} className={className ?? styles.control} {...input} />
      {hint ? <FieldDescription className={styles.hint}>{hint}</FieldDescription> : null}
      <FieldError className={styles.error}>{error}</FieldError>
    </Field>
  );
}

/** Uncontrolled: React empties it when an answer arrives, so a password never stays after an error. */
export function PasswordField({ name, label, error, hint, autoComplete }: Shared & { autoComplete: string }) {
  return (
    <Field name={name} invalid={Boolean(error)} className={styles.field}>
      <FieldLabel>{label}</FieldLabel>
      <PasswordInput className={styles.password} autoComplete={autoComplete} required>
        <PasswordInputControl id={`campo-${name}`} className={styles.control} maxLength={128} />
      </PasswordInput>
      {hint ? <FieldDescription className={styles.hint}>{hint}</FieldDescription> : null}
      <FieldError className={styles.error}>{error}</FieldError>
    </Field>
  );
}
