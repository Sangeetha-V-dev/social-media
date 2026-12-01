"use client";

import { useFormStatus } from "react-dom";

import { Button, type ButtonProps } from "@/components/ui/button";

export type SubmitButtonProps = Omit<ButtonProps, "type">;

/**
 * Submit button for a `<form action={serverAction}>`. Shows the loading state
 * while the action runs, which also prevents a double submit. Must be
 * rendered inside the form.
 */
export function SubmitButton({ variant = "primary", loading, ...props }: SubmitButtonProps) {
  const { pending } = useFormStatus();
  return <Button type="submit" variant={variant} loading={pending || loading} {...props} />;
}
