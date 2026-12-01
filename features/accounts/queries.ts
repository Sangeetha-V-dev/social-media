import "server-only";

import { env } from "@/config/env";
import { getPlatform, isPlatformEnabled, isPlatformId, type PlatformId } from "@/config/platforms";
import { can } from "@/lib/dal/permissions";
import { requireWorkspace, requireWorkspacePermission, type WorkspaceContext } from "@/lib/dal/workspace";
import { logger } from "@/lib/logger";
import { getPlatformCapabilities } from "@/lib/social/capabilities";
import { loadPendingConnection, TOKEN_POLICIES } from "@/lib/social/oauth/tokens";
import { listAvailableAdapters } from "@/lib/social/registry";
import { uuidSchema } from "@/lib/validations/common";

import { summariseCapabilities } from "./capability-summary";
import { listLiveExternalIds } from "./connect";
import { isPlatformConfigured } from "./oauth";
import { accountCapabilitiesSchema } from "./schemas";
import {
  isAccountStatus,
  PLATFORM_REQUIREMENT_NOTES,
  type ConnectablePlatformDto,
  type PendingSelectionDto,
  type PublishTargetDto,
  type SocialAccountDto,
} from "./types";

/**
 * Reads of the social accounts feature. Every query resolves the workspace through the data
 * access layer (not-found for non-members), uses the caller's session so Row Level Security
 * applies, and still filters by the workspace id. `social_accounts` has no token columns.
 */

const ACCOUNT_COLUMNS =
  "id, platform, account_type, display_name, username, avatar_url, profile_url, status, granted_scopes, capabilities, token_expires_at, last_synced_at, last_error, created_at";

/** Far above any plan limit; the list is not paginated. */
const MAX_ACCOUNTS = 200;

type AccountRow = {
  id: string;
  platform: string;
  account_type: string;
  display_name: string;
  username: string | null;
  avatar_url: string | null;
  profile_url: string | null;
  status: string;
  granted_scopes: string[];
  capabilities: unknown;
  token_expires_at: string | null;
  last_synced_at: string | null;
  last_error: string | null;
  created_at: string;
};

function toDto(row: AccountRow): SocialAccountDto | null {
  // A row of a platform or status this build does not know is left out rather than guessed at.
  if (!isPlatformId(row.platform) || !isAccountStatus(row.status)) return null;
  const capabilities = accountCapabilitiesSchema.safeParse(row.capabilities);
  return {
    id: row.id,
    platform: row.platform,
    accountType: row.account_type,
    displayName: row.display_name,
    username: row.username,
    avatarUrl: row.avatar_url,
    profileUrl: row.profile_url,
    status: row.status,
    grantedScopes: row.granted_scopes,
    capabilities: capabilities.success ? capabilities.data : null,
    tokenExpiresAt: row.token_expires_at,
    lastSyncedAt: row.last_synced_at,
    lastError: row.last_error,
    connectedAt: row.created_at,
    platformEnabled: isPlatformEnabled(row.platform, env.ENABLED_PLATFORMS),
  };
}

async function fetchAccounts(
  ctx: WorkspaceContext,
  statuses?: readonly string[],
): Promise<SocialAccountDto[]> {
  let query = ctx.supabase
    .from("social_accounts")
    .select(ACCOUNT_COLUMNS)
    .eq("workspace_id", ctx.workspace.id)
    .order("platform", { ascending: true })
    .order("display_name", { ascending: true })
    .limit(MAX_ACCOUNTS);
  if (statuses) query = query.in("status", [...statuses]);

  const { data, error } = await query;
  if (error) {
    logger.error("Social accounts could not be listed", { code: error.code, reason: error.message });
    throw new Error("Social accounts could not be listed");
  }
  return (data ?? []).map(toDto).filter((account): account is SocialAccountDto => account !== null);
}

/** Every account of the workspace, disconnected ones included, ordered by platform and name. */
export async function listSocialAccounts(workspaceSlug: string): Promise<SocialAccountDto[]> {
  const ctx = await requireWorkspacePermission(workspaceSlug, "accounts.read");
  return fetchAccounts(ctx);
}

/** One account, or null when it does not exist in this workspace. */
export async function getSocialAccount(
  workspaceSlug: string,
  accountId: string,
): Promise<SocialAccountDto | null> {
  const ctx = await requireWorkspacePermission(workspaceSlug, "accounts.read");
  if (!uuidSchema.safeParse(accountId).success) return null;

  const { data, error } = await ctx.supabase
    .from("social_accounts")
    .select(ACCOUNT_COLUMNS)
    .eq("workspace_id", ctx.workspace.id)
    .eq("id", accountId)
    .maybeSingle();
  if (error) {
    logger.error("Social account could not be read", { code: error.code, reason: error.message });
    throw new Error("Social account could not be read");
  }
  return data ? toDto(data) : null;
}

/** Accounts whose login stopped working. Drives the reconnect banner of the shell. */
export async function listAccountsNeedingReauth(workspaceSlug: string): Promise<SocialAccountDto[]> {
  const ctx = await requireWorkspacePermission(workspaceSlug, "accounts.read");
  return fetchAccounts(ctx, ["needs_reauth"]);
}

/**
 * Accounts the composer can post to: connected, on an enabled platform, and with at least
 * one kind of post their granted permissions allow.
 */
export async function listPublishTargets(workspaceSlug: string): Promise<PublishTargetDto[]> {
  const ctx = await requireWorkspacePermission(workspaceSlug, "accounts.read");
  const accounts = await fetchAccounts(ctx, ["active", "expiring_soon"]);

  const targets: PublishTargetDto[] = [];
  for (const account of accounts) {
    if (!account.platformEnabled || !account.capabilities) continue;
    if (account.status !== "active" && account.status !== "expiring_soon") continue;
    const { publish, limits } = account.capabilities;
    if (!Object.values(publish).some(Boolean)) continue;
    targets.push({
      id: account.id,
      platform: account.platform,
      displayName: account.displayName,
      username: account.username,
      avatarUrl: account.avatarUrl,
      status: account.status,
      publish,
      limits,
    });
  }
  return targets;
}

/**
 * Platforms whose login is renewed without the person doing anything, so the card shows
 * "Renewed automatically" instead of the (short) expiry of the current token. LinkedIn is
 * left out: its refresh tokens exist only for approved partners.
 */
export function listAutoRenewPlatforms(): PlatformId[] {
  return (Object.keys(TOKEN_POLICIES) as PlatformId[]).filter(
    (platform) => TOKEN_POLICIES[platform]?.mode !== "none" && platform !== "linkedin",
  );
}

function describePlatform(platform: PlatformId): ConnectablePlatformDto {
  const notes = PLATFORM_REQUIREMENT_NOTES[platform];
  const summary = summariseCapabilities(getPlatformCapabilities(platform));
  return {
    platform,
    displayName: getPlatform(platform).displayName,
    configured: isPlatformConfigured(platform),
    requirements: notes?.requirements ?? [],
    supported: summary.supported,
    notSupported: [...summary.notSupported, ...(notes?.notSupported ?? [])],
    limits: [...summary.limits, ...(notes ? [notes.connection] : [])],
  };
}

/**
 * Platforms offered in the "Connect account" dialog: only those with an adapter that are
 * enabled in this environment. Empty for roles that cannot connect accounts.
 */
export async function listConnectablePlatforms(workspaceSlug: string): Promise<ConnectablePlatformDto[]> {
  const ctx = await requireWorkspace(workspaceSlug);
  if (!can(ctx.role, "accounts.connect")) return [];
  return listAvailableAdapters().map((adapter) => describePlatform(adapter.platform));
}

/**
 * The Pages or channels waiting on the selection screen. Null when nothing is pending for
 * this user and workspace, when it expired, or when the role cannot connect accounts.
 * Tokens stay on the server: only names and ids are returned.
 */
export async function getPendingSelection(
  workspaceSlug: string,
  stateId: string,
): Promise<PendingSelectionDto | null> {
  const ctx = await requireWorkspace(workspaceSlug);
  if (!can(ctx.role, "accounts.connect")) return null;
  if (!uuidSchema.safeParse(stateId).success) return null;

  const pending = await loadPendingConnection({
    stateId,
    userId: ctx.user.id,
    workspaceId: ctx.workspace.id,
  });
  if (!pending) return null;

  const live =
    (await listLiveExternalIds(
      ctx,
      pending.platform,
      pending.accounts.map((account) => account.externalAccountId),
    )) ?? new Set<string>();

  return {
    stateId,
    platform: pending.platform,
    accounts: pending.accounts.map((account) => ({
      externalAccountId: account.externalAccountId,
      accountType: account.accountType,
      displayName: account.displayName,
      username: account.username,
      avatarUrl: account.avatarUrl,
      unavailableReason: account.unavailableReason,
      alreadyConnected: live.has(account.externalAccountId),
    })),
  };
}
