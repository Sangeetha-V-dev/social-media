import { LoaderCircle } from "lucide-react";
import type { ComponentProps } from "react";

import { cn } from "@/lib/utils/cn";

import { buttonVariants, type ButtonSize, type ButtonVariant } from "./button";

const SQUARE: Record<ButtonSize, string> = {
  sm: "size-8 px-0",
  md: "size-9 px-0",
  lg: "size-10 px-0",
};

export type IconButtonProps = Omit<ComponentProps<"button">, "aria-label"> & {
  /** Required: an icon alone has no accessible name. Say what and which ("Remove Ada"). */
  "aria-label": string;
  variant?: Exclude<ButtonVariant, "link">;
  size?: ButtonSize;
  loading?: boolean;
};

/** Square button that holds a single icon. */
export function IconButton({
  variant = "ghost",
  size = "md",
  loading = false,
  disabled,
  type = "button",
  className,
  children,
  ...props
}: IconButtonProps) {
  return (
    <button
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={buttonVariants({
        variant,
        size,
        className: cn("shrink-0 [&_svg]:size-4", SQUARE[size], className),
      })}
      {...props}
    >
      {loading ? (
        <LoaderCircle aria-hidden="true" className="motion-safe:animate-spin" />
      ) : (
        children
      )}
    </button>
  );
}
