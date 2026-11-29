import type { ComponentProps } from "react";

import { cn } from "@/lib/utils/cn";

export type BadgeVariant = "neutral" | "success" | "warning" | "danger" | "info" | "primary";

const VARIANTS: Record<BadgeVariant, string> = {
  neutral: "border-border bg-surface-2 text-muted",
  success: "border-transparent bg-success-soft text-success",
  warning: "border-transparent bg-warning-soft text-warning",
  danger: "border-transparent bg-danger-soft text-danger",
  info: "border-transparent bg-info-soft text-info",
  primary: "border-transparent bg-primary-soft text-primary",
};

export type BadgeProps = ComponentProps<"span"> & {
  variant?: BadgeVariant;
};

/** Small label. Always put text inside: colour is never the only signal. */
export function Badge({ variant = "neutral", className, ...props }: BadgeProps) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap",
        VARIANTS[variant],
        className,
      )}
      {...props}
    />
  );
}
