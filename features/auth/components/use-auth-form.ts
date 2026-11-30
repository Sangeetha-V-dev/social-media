"use client";

import { useActionState, useEffect, useRef, useState, type FormEvent } from "react";

import type { ActionResult } from "@/lib/utils/result";

import type { AuthFormState } from "../types";

type AuthAction<T> = (prevState: AuthFormState<T>, formData: FormData) => Promise<ActionResult<T>>;

/**
 * Shared behaviour of the auth forms:
 * - runs the Server Action through `useActionState`;
 * - moves focus to the result (error summary or confirmation) after each submit;
 * - keeps the non-secret fields filled in after a failed submit. React resets an
 *   uncontrolled form when its action finishes, back to each `defaultValue`.
 */
export function useAuthForm<T = void>(action: AuthAction<T>, keep: readonly string[] = ["email"]) {
  const [state, formAction] = useActionState<AuthFormState<T>, FormData>(action, null);
  const [values, setValues] = useState<Readonly<Record<string, string>>>({});
  const resultRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (state) resultRef.current?.focus();
  }, [state]);

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    const data = new FormData(event.currentTarget);
    const kept: Record<string, string> = {};
    for (const name of keep) {
      const value = data.get(name);
      if (typeof value === "string") kept[name] = value;
    }
    setValues(kept);
  }

  const error = state && !state.ok ? state.error : null;

  return {
    state,
    formAction,
    onSubmit,
    /** Attach to the element that shows the result so it receives focus. */
    resultRef,
    /** Form-level error text, or null. */
    errorMessage: error?.message ?? null,
    /** First error of one field, or undefined. */
    fieldError: (name: string): string | undefined => error?.fieldErrors?.[name]?.[0],
    /** Last submitted value of a kept field, for `defaultValue`. */
    valueOf: (name: string): string | undefined => values[name],
  };
}
