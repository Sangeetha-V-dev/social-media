"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { getPlatform } from "@/config/platforms";
import { assertWithinLimit } from "@/features/billing/limits";
import { internalFailure, validationFailure, workspaceSlugOf } from "@/features/workspaces/action-helpers";
import { logActivity } from "@/lib/audit/log";
import { routes } from "@/lib/constants/routes";
import { authorizeAction, type WorkspaceContext } from "@/lib/dal/workspace";
import { logger } from "@/lib/logger";
import { rateLimit } from "@/lib/security/rate-limit";
import { toSocialApiError } from "@/lib/social/errors";
import { applyBaseUrlOverride } from "@/lib/social/http";
import { createOAuthState } from "@/lib/social/oauth/state";
import { clearPendingConnection, loadPendingConnection } from "@/lib/social/oauth/tokens";
import { getAdapter, isPlatformAvailable, PLATFORM_USES_PKCE } from "@/lib/social/registry";
import { fail, ok, type ActionResult } from "@/lib/utils/result";

import { connectAccounts } from "./connect";
import { isPlatformConfigured, socialCallbackUrl } from "./oauth";
import {
  cancelAccountSelectionSchema,
  completeAccountSelectionSchema,
  disconnectAccountSchema,
  renameAccountSchema,
  startConnectSchema,
  type CancelAccountSelectionInput,
  type CompleteAccountSelectionInput,
  type DisconnectAccountInput,
  type RenameAccountInput,
  type StartConnectInput,
} from "./schemas";
import type { ConnectedAccountsResultDto, DisconnectResultDto } from "./types";
import { disconnectAccount } from "./worker";

/**
 * Social account Server Actions (docs/API_DOCUMENTATION.md 4.4). Every one is a public
 * endpoint: session → membership → permission → rate limit → Zod → work → audit log.
 *
 * Account ids from the browser are never trusted to belong to the workspace: each is read
 * together with the workspace id of the verified membership before anything is changed.
 * No action returns, logs or redirects with a token, an authorization code or a state value.
 */

/**
 * Route file of the workspace layout as `revalidatePath` expects a pattern: the file
 * structure, route group included (node_modules/next/dist/docs, `revalidatePath`:
 * "a string that represents your route file structure", "or with route groups").
 */
const WORKSPACE_LAYOUT = "/(app)/w/[workspaceSlug]";
const SELECTION_EXPIRED =
  "This list of accounts has expired. Start again with “Connect account”; nothing was connected.";

type Failure<T> = Extract<ActionResult<T>, { ok: false }>;

function isHttpUrl(value: string): value is `http:${string}` | `https:${string}` {
  try {
    const { protocol } = new URL(value);
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
}

/** The account row, only when it belongs to the workspace of the caller (RLS applies as well). */
async function findAccount(ctx: WorkspaceContext, accountId: string) {
  return ctx.supabase
    .from("social_accounts")
    .select("id, platform, status, display_name")
    .eq("id", accountId)
    .eq("workspace_id", ctx.workspace.id)
    .maybeSingle();
}

/**
 * Starts the OAuth flow of a platform and redirects the browser to it. Returns only when
 * the flow cannot start. Limits: 10 starts per hour per user; plan limit `max_social_accounts`.
 */
export async function startConnectAction(input: StartConnectInput): Promise<ActionResult<void>> {
  const auth = await authorizeAction<void>(workspaceSlugOf(input), "accounts.connect");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const limit = await rateLimit("oauthConnectStart", ctx.user.id);
  if (!limit.allowed) {
    const minutes = Math.max(1, Math.ceil(limit.retryAfterSeconds / 60));
    return fail(
      "RATE_LIMITED",
      `You have started too many connections in the last hour. Try again in about ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`,
      { retryAfterSeconds: limit.retryAfterSeconds },
    );
  }

  const parsed = startConnectSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error, "Choose a platform to connect.");
  const { platform, reconnectAccountId } = parsed.data;
  const platformName = getPlatform(platform).displayName;

  // A platform that is switched off is answered exactly like one that does not exist.
  if (!isPlatformAvailable(platform)) {
    return fail("NOT_SUPPORTED", "This platform cannot be connected.");
  }
  if (!isPlatformConfigured(platform)) {
    logger.warn("accounts.platform_not_configured", { platform });
    return fail("NOT_SUPPORTED", `${platformName} is not set up in this environment yet.`);
  }

  // Reconnecting an account that already counts against the plan needs no free seat.
  // The callback checks the limit again against the accounts the platform really returns.
  let countsAsNew = true;
  if (reconnectAccountId) {
    const { data: existing, error } = await findAccount(ctx, reconnectAccountId);
    if (error) return internalFailure("accounts.reconnect_lookup_failed", error);
    if (!existing || existing.platform !== platform) {
      return fail("NOT_FOUND", "This account does not exist in this workspace.");
    }
    countsAsNew = existing.status === "disconnected";
  }
  if (countsAsNew) {
    const withinLimit = await assertWithinLimit(ctx, "social_accounts");
    if (!withinLimit.ok) return withinLimit;
  }

  let authorizationUrl: string;
  try {
    const created = await createOAuthState({
      userId: ctx.user.id,
      workspaceId: ctx.workspace.id,
      platform,
      redirectTo: routes.workspace(ctx.workspace.slug).accounts(),
      usePkce: PLATFORM_USES_PKCE[platform] === true,
    });
    // In tests `SOCIAL_API_BASE_URL_OVERRIDE` sends the browser to the mock platform as well.
    authorizationUrl = applyBaseUrlOverride(
      getAdapter(platform).getAuthorizationUrl({
        state: created.state,
        ...(created.codeChallenge ? { codeChallenge: created.codeChallenge } : {}),
        redirectUri: socialCallbackUrl(platform),
      }),
    );
  } catch (error) {
    logger.error("accounts.connect_start_failed", { platform, error: toSocialApiError(error, platform).toJSON() });
    return fail("INTERNAL", `The connection to ${platformName} could not be started. Try again in a moment.`);
  }
  if (!isHttpUrl(authorizationUrl)) {
    return fail("INTERNAL", `The connection to ${platformName} could not be started. Try again in a moment.`);
  }

  logger.info("accounts.connect_started", { platform, workspaceId: ctx.workspace.id, userId: ctx.user.id });
  redirect(authorizationUrl);
}

/**
 * Saves the Pages or channels chosen on the selection screen. The token set waits encrypted
 * on the server; the browser sends only the ids it picked from the list it was shown.
 */
export async function completeAccountSelectionAction(
  input: CompleteAccountSelectionInput,
): Promise<ActionResult<ConnectedAccountsResultDto>> {
  const auth = await authorizeAction<ConnectedAccountsResultDto>(workspaceSlugOf(input), "accounts.connect");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  // Each call decrypts the waiting token set and calls the platform once per chosen account.
  const limit = await rateLimit("accountSelection", ctx.user.id);
  if (!limit.allowed) {
    return fail("RATE_LIMITED", "Too many attempts to connect accounts. Wait a while and try again.", {
      retryAfterSeconds: limit.retryAfterSeconds,
    });
  }

  const parsed = completeAccountSelectionSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error, "Choose at least one account.");
  const { stateId, externalAccountIds } = parsed.data;
  const pendingRef = { stateId, userId: ctx.user.id, workspaceId: ctx.workspace.id };

  let pending: Awaited<ReturnType<typeof loadPendingConnection>>;
  try {
    pending = await loadPendingConnection(pendingRef);
  } catch (error) {
    logger.error("accounts.pending_unreadable", { error: toSocialApiError(error).toJSON() });
    return fail("INTERNAL", "Something went wrong on our side. Start again with “Connect account”.");
  }
  if (!pending) return fail("NOT_FOUND", SELECTION_EXPIRED);
  if (!isPlatformAvailable(pending.platform)) {
    return fail("NOT_SUPPORTED", "This platform cannot be connected.");
  }

  const offered = new Map(pending.accounts.map((account) => [account.externalAccountId, account]));
  const chosen = externalAccountIds.map((id) => offered.get(id));
  if (chosen.some((account) => account === undefined || account.unavailableReason !== null)) {
    return fail("VALIDATION", "One of the chosen accounts cannot be connected. Reload the page and choose again.", {
      fieldErrors: { externalAccountIds: ["Choose accounts from the list."] },
    });
  }

  const result = await connectAccounts(ctx, {
    platform: pending.platform,
    loginTokens: pending.tokens,
    accounts: chosen.filter((account) => account !== undefined),
  });
  // On a plan limit the list stays, so the person can choose fewer accounts.
  if (!result.ok) return result as Failure<ConnectedAccountsResultDto>;

  await clearPendingConnection(pendingRef);
  revalidatePath(WORKSPACE_LAYOUT, "layout");
  return ok({ connected: result.data.length, platform: pending.platform });
}

/** Throws away a pending selection (and its encrypted token set) when the person cancels. */
export async function cancelAccountSelectionAction(
  input: CancelAccountSelectionInput,
): Promise<ActionResult<void>> {
  const auth = await authorizeAction<void>(workspaceSlugOf(input), "accounts.connect");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const parsed = cancelAccountSelectionSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);

  await clearPendingConnection({
    stateId: parsed.data.stateId,
    userId: ctx.user.id,
    workspaceId: ctx.workspace.id,
  });
  return ok();
}

/**
 * Disconnects an account: revokes at the platform where it has a revoke endpoint, deletes
 * the stored credentials, marks the account `disconnected` and cancels its pending jobs.
 */
export async function disconnectAccountAction(
  input: DisconnectAccountInput,
): Promise<ActionResult<DisconnectResultDto>> {
  const auth = await authorizeAction<DisconnectResultDto>(workspaceSlugOf(input), "accounts.disconnect");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const parsed = disconnectAccountSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);

  const { data: account, error } = await findAccount(ctx, parsed.data.accountId);
  if (error) return internalFailure("accounts.disconnect_lookup_failed", error);
  if (!account) return fail("NOT_FOUND", "This account does not exist in this workspace.");
  if (account.status === "disconnected") return ok({ revokedAtPlatform: false });

  const result = await disconnectAccount({
    workspaceId: ctx.workspace.id,
    accountId: account.id,
    platform: account.platform,
  });
  if (!result.ok) {
    return fail("INTERNAL", "The account could not be disconnected. Try again in a moment.");
  }

  await logActivity(
    ctx,
    "social_account.disconnected",
    { type: "social_account", id: account.id },
    { platform: account.platform, revokedAtPlatform: result.revoked, cancelledJobs: result.cancelledJobs },
  );
  revalidatePath(WORKSPACE_LAYOUT, "layout");
  return ok({ revokedAtPlatform: result.revoked });
}

/** Changes the name an account is shown with inside the workspace. Nothing changes at the platform. */
export async function renameAccountAction(input: RenameAccountInput): Promise<ActionResult<void>> {
  const auth = await authorizeAction<void>(workspaceSlugOf(input), "accounts.connect");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const parsed = renameAccountSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);

  const { data, error } = await ctx.supabase
    .from("social_accounts")
    .update({ display_name: parsed.data.displayName })
    .eq("id", parsed.data.accountId)
    .eq("workspace_id", ctx.workspace.id)
    .select("id")
    .maybeSingle();
  if (error) return internalFailure("accounts.rename_failed", error);
  if (!data) return fail("NOT_FOUND", "This account does not exist in this workspace.");

  await logActivity(ctx, "social_account.renamed", { type: "social_account", id: data.id });
  revalidatePath(WORKSPACE_LAYOUT, "layout");
  return ok();
}
