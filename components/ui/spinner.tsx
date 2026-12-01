import { LoaderCircle } from "lucide-react";

import { cn } from "@/lib/utils/cn";

export type SpinnerSize = "sm" | "md" | "lg";

const SIZES: Record<SpinnerSize, string> = {
  sm: "size-4",
  md: "size-5",
  lg: "size-8",
};

export type SpinnerProps = {
  size?: SpinnerSize;
  /** Announced to screen readers. */
  label?: string;
  className?: string;
};

/** Standalone loading indicator. Inside a button use the `loading` prop of `Button` instead. */
export function Spinner({ size = "md", label = "Loading", className }: SpinnerProps) {
  return (
    <span role="status" className={cn("inline-flex items-center text-muted", className)}>
      <LoaderCircle aria-hidden="true" className={cn("motion-safe:animate-spin", SIZES[size])} />
      <span className="sr-only">{label}</span>
    </span>
  );
}
