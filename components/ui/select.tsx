import type { ComponentProps } from "react";

import { cn } from "@/lib/utils/cn";

import { controlBase, focusRing } from "./styles";

export type SelectProps = ComponentProps<"select">;

/** Native `<select>` for short, simple lists. Use `Combobox` when the list needs searching. */
export function Select({ className, children, ...props }: SelectProps) {
  return (
    <select className={cn(controlBase, "h-9 cursor-pointer pr-8", focusRing, className)} {...props}>
      {children}
    </select>
  );
}
