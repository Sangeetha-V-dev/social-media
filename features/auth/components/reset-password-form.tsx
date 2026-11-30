"use client";

import { FormError } from "@/components/forms/form-error";
import { SubmitButton } from "@/components/forms/submit-button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { PASSWORD_MIN_LENGTH } from "@/config/limits";

import { updatePasswordAction } from "../actions";
import { useAuthForm } from "./use-auth-form";

export function ResetPasswordForm() {
  const { formAction, resultRef, errorMessage, fieldError } = useAuthForm(updatePasswordAction, []);

  return (
    <form action={formAction} noValidate className="flex flex-col gap-4">
      <FormError ref={resultRef} message={errorMessage} />

      <Field
        label="New password"
        required
        hint={`At least ${PASSWORD_MIN_LENGTH} characters.`}
        error={fieldError("password")}
      >
        <Input name="password" type="password" autoComplete="new-password" />
      </Field>

      <SubmitButton className="w-full">Save new password</SubmitButton>
    </form>
  );
}
