import type { ComponentProps, ReactNode } from "react";

import { cn } from "@/lib/utils/cn";

import { focusRing } from "./styles";

export type CheckboxProps = Omit<ComponentProps<"input">, "type"> & {
  /** Visible label. Without it, pass `aria-label`. */
  label?: ReactNode;
  description?: ReactNode;
};

/** Native checkbox. `className` styles the wrapping `<label>`. */
export function Checkbox({ label, description, className, disabled, ...props }: CheckboxProps) {
  return (
    <label
      className={cn(
        "inline-flex min-h-6 min-w-6 items-start gap-2 text-sm text-text",
        label ? "cursor-pointer" : "items-center justify-center",
        disabled && "cursor-not-allowed opacity-60",
        className,
      )}
    >
      <input
        type="checkbox"
        disabled={disabled}
        className={cn(
          "size-4 shrink-0 cursor-pointer rounded-xs accent-primary disabled:cursor-not-allowed",
          label ? "mt-0.5" : null,
          focusRing,
        )}
        {...props}
      />
      {label ? (
        <span className="min-w-0">
          {label}
          {description ? <span className="block text-xs text-muted">{description}</span> : null}
        </span>
      ) : null}
    </label>
  );
}
