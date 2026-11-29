import type { ComponentProps } from "react";

import { cn } from "@/lib/utils/cn";

import { controlBase, focusRing } from "./styles";

export type TextareaProps = ComponentProps<"textarea">;

export function Textarea({ rows = 4, className, ...props }: TextareaProps) {
  return (
    <textarea
      rows={rows}
      className={cn(controlBase, "min-h-20 py-2", focusRing, className)}
      {...props}
    />
  );
}
