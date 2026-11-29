import "server-only";

import { redirect } from "next/navigation";
import { cache } from "react";

import { routes } from "@/lib/constants/routes";
import { safeRedirectPath } from "@/lib/security/safe-redirect";
import { createClient } from "@/lib/supabase/server";

export type SessionUser = {
  id: string;
  email: string | null;
  /** Authenticator assurance level from the token (`aal1` or `aal2`). */
  aal: string | null;
};

/**
 * Verified session of the caller, or null when signed out.
 *
 * Uses getClaims(), which verifies the token signature. React cache() de-duplicates
 * calls inside one Server Component render; Server Actions and Route Handlers
 * should call this once and pass the result down.
 */
export const getSession = cache(async (): Promise<SessionUser | null> => {
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getClaims();
  const claims = data?.claims;
  if (error || !claims || typeof claims.sub !== "string") return null;

  return {
    id: claims.sub,
    email: typeof claims.email === "string" ? claims.email : null,
    aal: typeof claims.aal === "string" ? claims.aal : null,
  };
});

/** For pages: returns the session or redirects to /login, keeping the return path. */
export async function requireSession(returnTo?: string): Promise<SessionUser> {
  const session = await getSession();
  if (session) return session;

  const next = returnTo ? safeRedirectPath(returnTo, "") : "";
  redirect(routes.login({ next: next || undefined }));
}
