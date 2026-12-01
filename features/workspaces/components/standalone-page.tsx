import type { ReactNode } from "react";

import { SubmitButton } from "@/components/forms/submit-button";
import { siteConfig } from "@/config/site";
import { cn } from "@/lib/utils/cn";

export type StandalonePageProps = {
  /** `md` for a single form or card, `lg` for lists. */
  width?: "md" | "lg";
  /**
   * Server Action that signs the user out. When given, a "Sign out" button is shown at the
   * top, because these pages have no user menu. The page passes it in, so this feature does
   * not import the actions of the auth feature.
   */
  signOutAction?: (formData: FormData) => Promise<void>;
  className?: string;
  children: ReactNode;
};

/**
 * Frame for signed-in pages that sit outside a workspace and so have no application shell:
 * onboarding, the workspace list and the invitation page. Provides the `<main>` landmark
 * that the "Skip to content" link targets.
 */
export function StandalonePage({
  width = "md",
  signOutAction,
  className,
  children,
}: StandalonePageProps) {
  return (
    <div
      className={cn(
        "mx-auto flex w-full flex-1 flex-col gap-8 px-4 py-6 sm:py-10",
        width === "md" ? "max-w-xl" : "max-w-3xl",
      )}
    >
      <header className="flex min-h-9 items-center justify-between gap-4">
        <p className="text-sm font-semibold tracking-tight text-text">{siteConfig.name}</p>
        {signOutAction ? (
          <form action={signOutAction}>
            <SubmitButton variant="ghost" size="sm">
              Sign out
            </SubmitButton>
          </form>
        ) : null}
      </header>
      <main id="main-content" tabIndex={-1} className={cn("flex flex-col gap-6 outline-hidden", className)}>
        {children}
      </main>
    </div>
  );
}
