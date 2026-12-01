import "server-only";

import type { PlatformId } from "@/config/platforms";
import { assertWithinLimit } from "@/features/billing/limits";
import type { WorkspaceContext } from "@/lib/dal/workspace";
import { logger } from "@/lib/logger";
import type { ConnectableAccount, TokenSet } from "@/lib/social/types";
import { fail, ok, type ActionResult } from "@/lib/utils/result";

import { saveConnectedAccounts, type SavedAccount } from "./worker";

/**
 * Last step of the connect flow, shared by the callback Route Handler (one account) and
 * `completeAccountSelectionAction` (several): plan limit, then save.
 *
 * `ctx` must be a verified membership whose role holds `accounts.connect`.
 */

/** External ids that are already live (not disconnected) in the workspace for this platform. */
export async function listLiveExternalIds(
  ctx: Pick<WorkspaceContext, "workspace" | "supabase">,
  platform: PlatformId,
  externalAccountIds: readonly string[],
): Promise<Set<string> | null> {
  if (externalAccountIds.length === 0) return new Set();
  const { data, error } = await ctx.supabase
    .from("social_accounts")
    .select("external_account_id")
    .eq("workspace_id", ctx.workspace.id)
    .eq("platform", platform)
    .neq("status", "disconnected")
    .in("external_account_id", [...externalAccountIds]);
  if (error) {
    logger.error("accounts.existing_lookup_failed", { code: error.code, reason: error.message });
    return null;
  }
  return new Set((data ?? []).map((row) => row.external_account_id));
}

export async function connectAccounts(
  ctx: WorkspaceContext,
  input: { platform: PlatformId; loginTokens: TokenSet; accounts: readonly ConnectableAccount[] },
): Promise<ActionResult<SavedAccount[]>> {
  const accounts = input.accounts.filter((account) => account.unavailableReason === null);
  if (accounts.length === 0) return fail("VALIDATION", "None of the chosen accounts can be connected.");

  // Reconnecting an account that already counts against the plan needs no free seat.
  const live = await listLiveExternalIds(
    ctx,
    input.platform,
    accounts.map((account) => account.externalAccountId),
  );
  if (live === null) return fail("INTERNAL", "Something went wrong on our side. Try again in a moment.");
  const added = accounts.filter((account) => !live.has(account.externalAccountId)).length;
  if (added > 0) {
    const limit = await assertWithinLimit(ctx, "social_accounts", added);
    if (!limit.ok) return limit;
  }

  const { saved, failed } = await saveConnectedAccounts({
    workspaceId: ctx.workspace.id,
    userId: ctx.user.id,
    platform: input.platform,
    loginTokens: input.loginTokens,
    accounts,
  });
  if (saved.length === 0) {
    return fail("INTERNAL", "The account could not be saved. Nothing was connected; try again in a moment.");
  }
  if (failed > 0) {
    logger.warn("accounts.partly_saved", { platform: input.platform, saved: saved.length, failed });
  }
  return ok(saved);
}
