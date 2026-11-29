import type { ComponentProps } from "react";

import { cn } from "@/lib/utils/cn";

import { controlBase, focusRing } from "./styles";

export type InputProps = ComponentProps<"input">;

export function Input({ type = "text", className, ...props }: InputProps) {
  return <input type={type} className={cn(controlBase, "h-9", focusRing, className)} {...props} />;
}
