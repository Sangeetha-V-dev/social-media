import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// Teach tailwind-merge the project's custom radius and shadow tokens so that
// e.g. `rounded-control` and `rounded-full` resolve to the last one given.
const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      radius: ["control", "card", "dialog"],
      shadow: ["card", "popover", "dialog"],
    },
  },
});

/** Joins class names and resolves conflicting Tailwind utilities (last wins). */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
