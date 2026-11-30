"use client";

import { usePathname } from "next/navigation";

import { findActiveNavItem } from "@/config/navigation";
import { cn } from "@/lib/utils/cn";

export type CurrentSectionTitleProps = {
  workspaceSlug: string;
  /** Shown on pages that are not a navigation section. */
  fallback: string;
  /** Labels for sections outside the navigation, by first path segment (`notifications`). */
  extraSections?: Readonly<Record<string, string>>;
  className?: string;
};

/** Name of the section the current page belongs to, for the header's title slot. */
export function CurrentSectionTitle({
  workspaceSlug,
  fallback,
  extraSections,
  className,
}: CurrentSectionTitleProps) {
  const pathname = usePathname();
  const segment = pathname.split("/")[3] ?? "";
  const label =
    findActiveNavItem(pathname, workspaceSlug)?.label ?? extraSections?.[segment] ?? fallback;

  return <p className={cn("truncate text-sm font-medium text-text", className)}>{label}</p>;
}
