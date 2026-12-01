import type { ComponentProps } from "react";

import { cn } from "@/lib/utils/cn";

/**
 * Placeholder block. Size it with `className` so it has the shape of the
 * content it replaces (`h-4 w-32`, `size-8 rounded-full`). Put
 * `aria-busy="true"` on the region that is loading.
 */
export function Skeleton({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      aria-hidden="true"
      className={cn("h-4 w-full rounded-control bg-surface-2 motion-safe:animate-pulse", className)}
      {...props}
    />
  );
}
