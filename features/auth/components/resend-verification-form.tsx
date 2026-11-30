"use client";

import { FormError } from "@/components/forms/form-error";
import { SubmitButton } from "@/components/forms/submit-button";

import { resendVerificationAction } from "../actions";
import { AUTH_MESSAGES } from "../types";
import { useAuthForm } from "./use-auth-form";

/** "Send the email again" on the check-your-inbox screen. The answer is always the same. */
export function ResendVerificationForm({ email }: { email: string }) {
  const { state, formAction, resultRef, errorMessage } = useAuthForm(resendVerificationAction, []);

  if (state?.ok) {
    return (
      <div
        ref={resultRef}
        role="status"
        tabIndex={-1}
        className="rounded-control border border-border bg-surface-2 px-3 py-2 text-sm text-text outline-hidden"
      >
        <p>{AUTH_MESSAGES.verificationResent}</p>
      </div>
    );
  }

  return (
    <form action={formAction} className="flex flex-col gap-3">
      <FormError ref={resultRef} message={errorMessage} />
      <input type="hidden" name="email" value={email} />
      <SubmitButton variant="secondary" className="w-full">
        Send the email again
      </SubmitButton>
    </form>
  );
}
