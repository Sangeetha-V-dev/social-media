import { NextResponse, type NextRequest } from "next/server";

import { callbackQuerySchema } from "@/features/auth/schemas";
import { routes } from "@/lib/constants/routes";
import { logger } from "@/lib/logger";
import { safeRedirectPath } from "@/lib/security/safe-redirect";
import { createClient } from "@/lib/supabase/server";

/**
 * GET /auth/callback?code&next
 *
 * Return leg of an OAuth login (PKCE). Exchanges the code for a session, then
 * redirects to a validated relative path. Every failure, including a provider
 * error or a cancelled login, goes to /login with the same short error code.
 */
export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const failure = NextResponse.redirect(
    new URL(routes.login({ error: "oauth_failed" }), request.url),
    302,
  );

  const parsed = callbackQuerySchema.safeParse({ code: searchParams.get("code") ?? undefined });
  if (!parsed.success) return failure;

  const supabase = await createClient();
  const { error } = await supabase.auth.exchangeCodeForSession(parsed.data.code);
  if (error) {
    logger.warn("auth.oauth_callback_failed", { errorCode: error.code, status: error.status });
    return failure;
  }

  const destination = safeRedirectPath(searchParams.get("next"), routes.workspaces());
  return NextResponse.redirect(new URL(destination, request.url), 302);
}
