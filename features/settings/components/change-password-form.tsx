"use client";

import { useEffect, useRef, useState, useTransition, type FormEvent } from "react";

import { FormError } from "@/components/forms/form-error";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import { PASSWORD_MIN_LENGTH } from "@/config/limits";

import { changePasswordAction } from "../actions";

type FieldErrors = { currentPassword?: string; password?: string; confirmPassword?: string };

/**
 * New password for the signed-in user. The current password is asked for and checked on the
 * server first. Other devices are signed out when the new one is saved.
 */
export function ChangePasswordForm() {
  const toast = useToast();
  const [currentPassword, setCurrentPassword] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const errorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (formError) errorRef.current?.focus();
  }, [formError]);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);

    startTransition(async () => {
      const result = await changePasswordAction({ currentPassword, password, confirmPassword });
      if (result.ok) {
        setFieldErrors({});
        setCurrentPassword("");
        setPassword("");
        setConfirmPassword("");
        toast.success("Password changed. Other devices were signed out.");
        return;
      }
      const errors = result.error.fieldErrors ?? {};
      const next: FieldErrors = {
        currentPassword: errors.currentPassword?.[0],
        password: errors.password?.[0],
        confirmPassword: errors.confirmPassword?.[0],
      };
      setFieldErrors(next);
      if (!next.currentPassword && !next.password && !next.confirmPassword) setFormError(result.error.message);
    });
  }

  return (
    <Card>
      <form onSubmit={handleSubmit} noValidate>
        <CardHeader>
          <CardTitle as="h2">Change password</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-5">
          <FormError ref={errorRef} message={formError} />
          <Field label="Current password" required error={fieldErrors.currentPassword}>
            <Input
              name="currentPassword"
              type="password"
              autoComplete="current-password"
              value={currentPassword}
              onChange={(event) => setCurrentPassword(event.target.value)}
              disabled={isPending}
            />
          </Field>
          <Field
            label="New password"
            required
            hint={`At least ${PASSWORD_MIN_LENGTH} characters.`}
            error={fieldErrors.password}
          >
            <Input
              name="password"
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              disabled={isPending}
            />
          </Field>
          <Field label="Repeat the new password" required error={fieldErrors.confirmPassword}>
            <Input
              name="confirmPassword"
              type="password"
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(event) => setConfirmPassword(event.target.value)}
              disabled={isPending}
            />
          </Field>
          <p className="text-xs text-muted">
            Saving a new password signs you out on every other device. You stay signed in here.
          </p>
        </CardContent>
        <CardFooter>
          <Button type="submit" variant="primary" loading={isPending}>
            Change password
          </Button>
        </CardFooter>
      </form>
    </Card>
  );
}
