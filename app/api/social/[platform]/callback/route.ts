import { NextResponse, type NextRequest } from "next/server";

import { connectAccounts } from "@/features/accounts/connect";
import { socialCallbackUrl } from "@/features/accounts/oauth";
import { oauthCallbackQuerySchema, platformSchema } from "@/features/accounts/schemas";
import type { ConnectErrorCode } from "@/features/accounts/types";
import { routes } from "@/lib/constants/routes";
import { can } from "@/lib/dal/permissions";
import { getSession } from "@/lib/dal/session";
import { lookupWorkspace } from "@/lib/dal/workspace";
import { logger } from "@/lib/logger";
import { toSocialApiError } from "@/lib/social/errors";
import { hashState } from "@/lib/social/oauth/pkce";
import { consumeOAuthState } from "@/lib/social/oauth/state";
import { savePendingConnection } from "@/lib/social/oauth/tokens";
import { getAdapter, isPlatformAvailable } from "@/lib/social/registry";
import type { ConnectableAccount, TokenSet } from "@/lib/social/types";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

/**
 * GET /api/social/[platform]/callback?code&state   (or ?error&state when the person cancels)
 *
 * Return leg of a social account connection (docs/API_DOCUMENTATION.md 3.2,
 * docs/SECURITY_ARCHITECTURE.md section 5). Public endpoint, so in this order:
 * enabled platform → session → single-use state bound to this user and platform → membership
 * and permission in the workspace the state was created for → code exchange → save.
 *
 * The workspace comes only from the consumed state row, never from the request.
 * Redirects carry a short result code; the authorization code, the state and tokens are
 * never put in a URL or a log line.
 */

/** Values of `error` (or `error_reason`) that mean "the person said no". */
const CANCEL_ERRORS = new Set([
  "access_denied",
  "user_denied",
  "user_cancelled_login",
  "user_cancelled_authorize",
]);

function redirectTo(request: NextRequest, path: string): NextResponse {
  const response = NextResponse.redirect(new URL(path, request.url), 302);
  // The callback URL carries the authorization code: keep it out of caches and referrers.
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  return response;
}

/** Slug of a workspace the signed-in user can see (Row Level Security decides), or null. */
async function findWorkspaceSlug(workspaceId: string): Promise<string | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("workspaces")
    .select("slug")
    .eq("id", workspaceId)
    .is("deleted_at", null)
    .maybeSingle();
  if (error) {
    logger.error("social.callback.workspace_lookup_failed", { code: error.code });
    return null;
  }
  return data?.slug ?? null;
}

/**
 * After a refused state: the workspace it was started in, only when this same user started
 * it, so the "expired, start again" message can be shown on the right page.
 */
async function findOwnStateWorkspaceSlug(state: string, userId: string): Promise<string | null> {
  try {
    const { data } = await createAdminClient()
      .from("oauth_states")
      .select("workspace_id")
      .eq("state_hash", hashState(state))
      .eq("user_id", userId)
      .maybeSingle();
    return data ? await findWorkspaceSlug(data.workspace_id) : null;
  } catch {
    return null;
  }
}

export async function GET(request: NextRequest, context: RouteContext<"/api/social/[platform]/callback">) {
  const { platform: rawPlatform } = await context.params;
  const parsedPlatform = platformSchema.safeParse(rawPlatform);
  // A platform that is switched off answers exactly like one that does not exist.
  if (!parsedPlatform.success || !isPlatformAvailable(parsedPlatform.data)) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }
  const platform = parsedPlatform.data;

  const user = await getSession();
  if (!user) {
    // The callback URL is not kept as `next`: it holds a single-use code that must not travel on.
    return redirectTo(request, routes.login({ next: routes.workspaces() }));
  }

  const { searchParams } = request.nextUrl;
  const query = oauthCallbackQuerySchema.safeParse({
    state: searchParams.get("state") ?? undefined,
    code: searchParams.get("code") ?? undefined,
    error: searchParams.get("error") ?? searchParams.get("error_reason") ?? undefined,
  });
  if (!query.success) {
    logger.warn("social.callback.invalid_query", { platform, userId: user.id });
    return redirectTo(request, routes.workspaces());
  }
  const { state, code, error: platformError } = query.data;

  // The state is consumed before anything else is looked at, also when the person cancelled:
  // it is single use, and only it says which workspace this flow belongs to.
  let consumed: Awaited<ReturnType<typeof consumeOAuthState>>;
  try {
    consumed = await consumeOAuthState({ state, userId: user.id, platform });
  } catch (error) {
    logger.error("social.callback.state_check_failed", { platform, error });
    return redirectTo(request, routes.workspaces());
  }
  if (!consumed.ok) {
    logger.warn("social.callback.state_rejected", { platform, userId: user.id, reason: consumed.reason });
    const slug = consumed.reason === "user_mismatch" ? null : await findOwnStateWorkspaceSlug(state, user.id);
    return redirectTo(
      request,
      slug ? routes.workspace(slug).accounts({ error: "state_invalid" }) : routes.workspaces(),
    );
  }

  // The user may have lost access or their role since the flow started.
  const slug = await findWorkspaceSlug(consumed.workspaceId);
  const lookup = slug ? await lookupWorkspace(slug) : null;
  if (!lookup || lookup.status !== "ok" || lookup.ctx.workspace.id !== consumed.workspaceId) {
    logger.warn("social.callback.not_a_member", { platform, userId: user.id });
    return redirectTo(request, routes.workspaces());
  }
  const { ctx } = lookup;
  const accountsPage = routes.workspace(ctx.workspace.slug);
  const finish = (result: { connected: string } | { error: ConnectErrorCode }) =>
    redirectTo(request, accountsPage.accounts(result));

  if (!can(ctx.role, "accounts.connect")) {
    logger.warn("Permission denied", {
      permission: "accounts.connect",
      role: ctx.role,
      workspaceId: ctx.workspace.id,
      userId: user.id,
    });
    return finish({ error: "forbidden" });
  }

  if (platformError !== undefined || code === undefined) {
    const cancelled = platformError !== undefined && CANCEL_ERRORS.has(platformError);
    logger.info("social.callback.platform_error", {
      platform,
      workspaceId: ctx.workspace.id,
      // A short platform word such as `access_denied`; cut in case a platform sends more.
      platformError: platformError?.slice(0, 60) ?? "missing_code",
    });
    return finish({ error: cancelled ? "cancelled" : "exchange_failed" });
  }

  let tokens: TokenSet;
  let accounts: ConnectableAccount[];
  try {
    const adapter = getAdapter(platform);
    tokens = await adapter.exchangeCode({
      code,
      ...(consumed.codeVerifier ? { codeVerifier: consumed.codeVerifier } : {}),
      redirectUri: socialCallbackUrl(platform),
    });
    accounts = await adapter.listConnectableAccounts(tokens);
  } catch (error) {
    logger.warn("social.callback.exchange_failed", {
      platform,
      workspaceId: ctx.workspace.id,
      error: toSocialApiError(error, platform).toJSON(),
    });
    return finish({ error: "exchange_failed" });
  }

  const connectable = accounts.filter((account) => account.unavailableReason === null);
  if (connectable.length === 0) {
    logger.info("social.callback.no_accounts", { platform, workspaceId: ctx.workspace.id, returned: accounts.length });
    return finish({ error: "no_accounts" });
  }

  // Several Pages or channels: nothing is saved until the person has chosen.
  if (accounts.length > 1) {
    try {
      await savePendingConnection({
        stateId: consumed.stateId,
        userId: user.id,
        workspaceId: ctx.workspace.id,
        tokens,
        accounts,
      });
    } catch (error) {
      logger.error("social.callback.pending_save_failed", {
        platform,
        error: toSocialApiError(error, platform).toJSON(),
      });
      return finish({ error: "save_failed" });
    }
    return redirectTo(request, accountsPage.accountsSelect({ state: consumed.stateId }));
  }

  const result = await connectAccounts(ctx, { platform, loginTokens: tokens, accounts: connectable });
  if (!result.ok) {
    return finish({ error: result.error.code === "LIMIT_REACHED" ? "limit_reached" : "save_failed" });
  }
  return finish({ connected: platform });
}
