"use client";

import Link from "next/link";

import { FormError } from "@/components/forms/form-error";
import { SubmitButton } from "@/components/forms/submit-button";
import { buttonVariants } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { routes } from "@/lib/constants/routes";

import { signInAction } from "../actions";
import { useAuthForm } from "./use-auth-form";

export type LoginFormProps = {
  /** Raw `next` query value. The Server Action validates it before redirecting. */
  next?: string;
  /** Message for an `?error=` code, shown until the first submit. */
  initialError?: string;
  /** Message for a `?message=` code, shown until the first submit. */
  notice?: string;
};

export function LoginForm({ next, initialError, notice }: LoginFormProps) {
  const { state, formAction, onSubmit, resultRef, errorMessage, fieldError, valueOf } =
    useAuthForm(signInAction);

  return (
    <form action={formAction} onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
      {notice && !state ? (
        <p
          role="status"
          className="rounded-control border border-border bg-surface-2 px-3 py-2 text-sm text-text"
        >
          {notice}
        </p>
      ) : null}
      <FormError ref={resultRef} message={state ? errorMessage : initialError} />

      {next ? <input type="hidden" name="next" value={next} /> : null}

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

      <Field label="Password" required error={fieldError("password")}>
        <Input name="password" type="password" autoComplete="current-password" />
      </Field>

      <div className="flex justify-end">
        <Link href={routes.forgotPassword()} className={buttonVariants({ variant: "link" })}>
          Forgot your password?
        </Link>
      </div>

      <SubmitButton className="w-full">Sign in</SubmitButton>
    </form>
  );
}
