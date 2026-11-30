import type { ReactNode } from "react";

import { PageHeader } from "@/components/shared/page-header";
import { EmptyState } from "@/components/ui/empty-state";

export type SectionPlaceholderProps = {
  /** Section name, rendered as the page's `<h1>`. */
  title: string;
  /** What the section will do, in one sentence. */
  description: string;
  /** A lucide icon element. Decorative. */
  icon?: ReactNode;
};

/**
 * Page body for a section that a later phase builds. It says plainly that the
 * section is not available yet. Replace the whole page when the feature lands.
 */
export function SectionPlaceholder({ title, description, icon }: SectionPlaceholderProps) {
  return (
    <>
      <PageHeader title={title} description={description} />
      <EmptyState
        icon={icon}
        title={`${title} is not available yet`}
        description="This section is still being built. Nothing is missing from your workspace; there is simply nothing to show here yet."
      />
    </>
  );
}
