"use client";

import { FormError } from "@/components/forms/form-error";
import { SubmitButton } from "@/components/forms/submit-button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { PASSWORD_MIN_LENGTH } from "@/config/limits";

import { signUpAction } from "../actions";
import { useAuthForm } from "./use-auth-form";

export function RegisterForm() {
  const { formAction, onSubmit, resultRef, errorMessage, fieldError, valueOf } = useAuthForm(
    signUpAction,
    ["fullName", "email"],
  );

  return (
    <form action={formAction} onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
      <FormError ref={resultRef} message={errorMessage} />

      <Field label="Name" required error={fieldError("fullName")}>
        <Input
          name="fullName"
          autoComplete="name"
          maxLength={120}
          defaultValue={valueOf("fullName")}
        />
      </Field>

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

      <Field
        label="Password"
        required
        hint={`At least ${PASSWORD_MIN_LENGTH} characters.`}
        error={fieldError("password")}
      >
        <Input name="password" type="password" autoComplete="new-password" />
      </Field>

      <SubmitButton className="w-full">Create account</SubmitButton>
    </form>
  );
}
