import type { ComponentProps, ReactNode } from "react";

import { cn } from "@/lib/utils/cn";

export type SwitchProps = Omit<ComponentProps<"input">, "type" | "role"> & {
  /** Visible label. Without it, pass `aria-label`. */
  label?: ReactNode;
};

/** On/off control: a native checkbox with `role="switch"`. `className` styles the `<label>`. */
export function Switch({ label, className, disabled, ...props }: SwitchProps) {
  return (
    <label
      className={cn(
        "relative inline-flex min-h-6 cursor-pointer items-center gap-2 text-sm text-text",
        disabled && "cursor-not-allowed opacity-60",
        className,
      )}
    >
      <input type="checkbox" role="switch" disabled={disabled} className="peer sr-only" {...props} />
      <span
        aria-hidden="true"
        className={cn(
          "relative h-5 w-9 shrink-0 rounded-full border border-border-strong bg-surface-2 motion-safe:transition-colors motion-safe:duration-150",
          "after:absolute after:top-0.5 after:left-0.5 after:size-3.5 after:rounded-full after:bg-muted after:content-[''] motion-safe:after:transition-transform motion-safe:after:duration-150",
          "peer-checked:border-primary peer-checked:bg-primary peer-checked:after:translate-x-4 peer-checked:after:bg-primary-fg",
          "peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ring",
        )}
      />
      {label ? <span className="min-w-0">{label}</span> : null}
    </label>
  );
}
