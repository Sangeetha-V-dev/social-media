import { Suspense, type ReactNode } from "react";

import { requireSession } from "@/lib/dal/session";

/**
 * Redirects to /login when there is no verified session. Renders nothing.
 *
 * It sits beside the page instead of around it, so it never delays the page or its
 * loading skeleton. It is a convenience, not the security boundary: `proxy.ts` already
 * redirects signed-out visitors, and every page, query and Server Action below calls the
 * data access layer itself.
 */
async function SessionGuard() {
  await requireSession();
  return null;
}

/** Signed-in area: onboarding, the workspace list, invitations and `/w/[workspaceSlug]`. */
export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <>
      {children}
      <Suspense fallback={null}>
        <SessionGuard />
      </Suspense>
    </>
  );
}
