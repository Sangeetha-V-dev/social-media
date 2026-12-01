import { cloneElement, useId, type ReactElement, type ReactNode } from "react";

import { cn } from "@/lib/utils/cn";

/** Props that `Field` sets on its control. Input, Textarea, Select and Combobox accept them. */
export type FieldControlProps = {
  id?: string;
  required?: boolean;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean | "true" | "false" | "grammar" | "spelling";
};

export type FieldProps = {
  label: ReactNode;
  /** Help text shown under the control. */
  hint?: ReactNode;
  /** Error text. When set, the control gets `aria-invalid`. */
  error?: ReactNode;
  required?: boolean;
  /** Control id. Generated when omitted. */
  id?: string;
  className?: string;
  /** Exactly one control element. */
  children: ReactElement<FieldControlProps>;
};

/** Wraps one control with a visible label, hint and error text, and links them for assistive technology. */
export function Field({ label, hint, error, required, id, className, children }: FieldProps) {
  const generatedId = useId();
  const controlId = id ?? children.props.id ?? generatedId;
  const hintId = `${controlId}-hint`;
  const errorId = `${controlId}-error`;
  const describedBy =
    [children.props["aria-describedby"], hint ? hintId : null, error ? errorId : null]
      .filter(Boolean)
      .join(" ") || undefined;

  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <label htmlFor={controlId} className="text-sm font-medium text-text">
        {label}
        {required ? (
          <span aria-hidden="true" className="ml-0.5 text-danger">
            *
          </span>
        ) : null}
      </label>
      {cloneElement(children, {
        id: controlId,
        required: required ?? children.props.required,
        "aria-describedby": describedBy,
        "aria-invalid": error ? true : children.props["aria-invalid"],
      })}
      {hint ? (
        <p id={hintId} className="text-xs text-muted">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
