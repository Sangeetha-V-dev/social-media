"use client";

import { FormError } from "@/components/forms/form-error";
import { SubmitButton } from "@/components/forms/submit-button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

import { requestPasswordResetAction } from "../actions";
import { AUTH_MESSAGES } from "../types";
import { useAuthForm } from "./use-auth-form";

export function ForgotPasswordForm() {
  const { state, formAction, onSubmit, resultRef, errorMessage, fieldError, valueOf } =
    useAuthForm(requestPasswordResetAction);

  if (state?.ok) {
    return (
      <div
        ref={resultRef}
        role="status"
        tabIndex={-1}
        className="rounded-control border border-border bg-surface-2 px-3 py-2 text-sm text-text outline-hidden"
      >
        <p>{AUTH_MESSAGES.resetRequested}</p>
      </div>
    );
  }

  return (
    <form action={formAction} onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
      <FormError ref={resultRef} message={errorMessage} />

      <Field label="Email" required error={fieldError("email")}>
        <Input
          name="email"
          type="email"
          autoComplete="email"
          inputMode="email"
          autoCapitalize="none"
          spellCheck={false}
          defaultValue={valueOf("email")}
        />
      </Field>

      <SubmitButton className="w-full">Send reset link</SubmitButton>
    </form>
  );
}
