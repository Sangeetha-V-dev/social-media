import { CircleAlert } from "lucide-react";
import type { Ref } from "react";

import { cn } from "@/lib/utils/cn";

export type FormErrorProps = {
  /** Error text from the Server Action result. Renders nothing when empty. */
  message?: string | null;
  /** Lets the form move focus here after a failed submit. */
  ref?: Ref<HTMLDivElement>;
  className?: string;
};

/** Form-level error summary. Announced as an alert; focusable so the form can move focus to it. */
export function FormError({ message, ref, className }: FormErrorProps) {
  if (!message) return null;

  return (
    <div
      ref={ref}
      role="alert"
      tabIndex={-1}
      className={cn(
        "flex items-start gap-2 rounded-control border border-danger bg-danger-soft px-3 py-2 text-sm text-danger outline-hidden",
        className,
      )}
    >
      <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <p className="min-w-0 wrap-anywhere">{message}</p>
    </div>
  );
}
