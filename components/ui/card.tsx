import type { ComponentProps } from "react";

import { cn } from "@/lib/utils/cn";

export type CardProps = ComponentProps<"div"> & {
  /** Adds `shadow-card` for cards that sit above the page. */
  raised?: boolean;
};

export function Card({ raised = false, className, ...props }: CardProps) {
  return (
    <div
      className={cn(
        "rounded-card border border-border bg-surface text-text",
        raised && "shadow-card",
        className,
      )}
      {...props}
    />
  );
}

export function CardHeader({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      className={cn("flex items-start justify-between gap-4 p-4 pb-0 sm:p-6 sm:pb-0", className)}
      {...props}
    />
  );
}

export type CardTitleProps = ComponentProps<"h3"> & {
  /** Heading level. Pick the one that keeps the page outline in order. */
  as?: "h2" | "h3" | "h4";
};

export function CardTitle({ as: Heading = "h3", className, ...props }: CardTitleProps) {
  return <Heading className={cn("text-sm font-medium text-text", className)} {...props} />;
}

export function CardContent({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("p-4 sm:p-6", className)} {...props} />;
}

export function CardFooter({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "flex items-center justify-end gap-2 border-t border-border px-4 py-3 sm:px-6",
        className,
      )}
      {...props}
    />
  );
}
