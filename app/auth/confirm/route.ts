import { NextResponse, type NextRequest } from "next/server";

import { confirmQuerySchema } from "@/features/auth/schemas";
import { routes } from "@/lib/constants/routes";
import { logger } from "@/lib/logger";
import { safeRedirectPath } from "@/lib/security/safe-redirect";
import { createClient } from "@/lib/supabase/server";

/**
 * GET /auth/confirm?token_hash&type&next
 *
 * Target of every email link (sign-up confirmation, password recovery, invitation).
 * Exchanges the single-use token hash for a session, then redirects to a validated
 * relative path. Every failure goes to /login with the same short error code;
 * the reason is only in the server log.
 */
export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const failure = NextResponse.redirect(
    new URL(routes.login({ error: "link_invalid" }), request.url),
    302,
  );

  const parsed = confirmQuerySchema.safeParse({
    token_hash: searchParams.get("token_hash") ?? undefined,
    type: searchParams.get("type") ?? undefined,
  });
  if (!parsed.success) return failure;
  const { token_hash, type } = parsed.data;

  const supabase = await createClient();
  const { error } = await supabase.auth.verifyOtp({ type, token_hash });
  if (error) {
    logger.warn("auth.confirm_failed", { errorCode: error.code, status: error.status, type });
    return failure;
  }

  // A recovery link can only lead to the screen that sets the new password.
  const destination =
    type === "recovery"
      ? routes.resetPassword()
      : safeRedirectPath(searchParams.get("next"), routes.workspaces());

  return NextResponse.redirect(new URL(destination, request.url), 302);
}
