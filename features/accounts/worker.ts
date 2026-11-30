import "server-only";

import { getPlatform, isPlatformId, type PlatformId } from "@/config/platforms";
import { logActivity } from "@/lib/audit/log";
import { routes } from "@/lib/constants/routes";
import type { CronJobContext, CronJobStats } from "@/lib/cron/run-job";
import { logger } from "@/lib/logger";
import { notify } from "@/lib/notifications/notify";
import { deriveCapabilities } from "@/lib/social/capabilities";
import { toSocialApiError } from "@/lib/social/errors";
import { subscribeFacebookPageWebhooks, unsubscribeFacebookPageWebhooks } from "@/lib/social/facebook";
import { subscribeInstagramWebhooks } from "@/lib/social/instagram";
import {
  deleteCredentials,
  getAdapterContext,
  refreshCredentials,
  revokeAndDeleteCredentials,
  storeCredentials,
  type RefreshOutcome,
} from "@/lib/social/oauth/tokens";
import { isPlatformAvailable } from "@/lib/social/registry";
import type { AdapterContext, ConnectableAccount, TokenSet } from "@/lib/social/types";
import { createAdminClient, type AdminSupabaseClient } from "@/lib/supabase/admin";
import type { Json } from "@/types/database.types";

/**
 * Server-only work of the social accounts feature that needs the secret-key client:
 * saving a finished connection, disconnecting, the Meta data-deletion request and the
 * `refresh-tokens` cron job.
 *
 * Every function takes its workspace id from a trusted source (a verified membership, the
 * consumed OAuth state row, or the account row itself) and filters every statement by it.
 * Tokens stay inside `Secret` and are never logged or returned.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_NAME_LENGTH = 200;

function toJson(value: object): { [key: string]: Json | undefined } {
  return JSON.parse(JSON.stringify(value)) as { [key: string]: Json | undefined };
}

/** Platform CDN and profile addresses are untrusted: only plain https URLs are stored. */
function httpsUrlOrNull(value: string | null): string | null {
  if (!value || value.length > 2000) return null;
  try {
    return new URL(value).protocol === "https:" ? value : null;
  } catch {
    return null;
  }
}

function accountHandle(account: { display_name: string; username: string | null }): string {
  if (!account.username) return account.display_name;
  return account.username.startsWith("@") ? account.username : `@${account.username}`;
}

function platformLabel(platform: string): string {
  return isPlatformId(platform) ? getPlatform(platform).displayName : platform;
}

// ---------------------------------------------------------------------------
// Saving a connection
// ---------------------------------------------------------------------------

export type SaveConnectedAccountsInput = {
  /** From the verified membership or the consumed OAuth state row. */
  workspaceId: string;
  /** The verified session user. */
  userId: string;
  platform: PlatformId;
  /** Token set of the login. Used for accounts that have no token of their own. */
  loginTokens: TokenSet;
  accounts: readonly ConnectableAccount[];
};

export type SavedAccount = {
  id: string;
  externalAccountId: string;
  displayName: string;
  /** True when the account already existed in the workspace and got new credentials. */
  reconnected: boolean;
};

export type SaveConnectedAccountsResult = { saved: SavedAccount[]; failed: number };

type WorkerDeps = { admin?: AdminSupabaseClient };

async function subscribeWebhooks(context: AdapterContext): Promise<void> {
  try {
    if (context.platform === "facebook") await subscribeFacebookPageWebhooks(context);
    else if (context.platform === "instagram") await subscribeInstagramWebhooks(context);
  } catch (error) {
    // Not fatal: comments and messages are still read by the sync job.
    logger.warn("accounts.webhook_subscribe_failed", {
      socialAccountId: context.socialAccountId,
      platform: context.platform,
      error: toSocialApiError(error, context.platform).toJSON(),
    });
  }
}

/**
 * Creates or updates `social_accounts` rows and stores their encrypted credentials.
 * An account that is already in the workspace keeps its id and its display name (a member
 * may have renamed it) and becomes `active` again.
 */
export async function saveConnectedAccounts(
  input: SaveConnectedAccountsInput,
  deps: WorkerDeps = {},
): Promise<SaveConnectedAccountsResult> {
  const admin = deps.admin ?? createAdminClient();
  const saved: SavedAccount[] = [];
  let failed = 0;

  for (const account of input.accounts) {
    if (account.unavailableReason !== null) continue;
    const tokens = account.tokens ?? input.loginTokens;
    const capabilities = deriveCapabilities(input.platform, tokens.scopes);

    const values = {
      account_type: account.accountType,
      username: account.username?.slice(0, MAX_NAME_LENGTH) ?? null,
      avatar_url: httpsUrlOrNull(account.avatarUrl),
      profile_url: httpsUrlOrNull(account.profileUrl),
      status: "active",
      granted_scopes: [...tokens.scopes],
      capabilities: toJson(capabilities),
      metadata: toJson(account.metadata),
      connected_by: input.userId,
      last_error: null,
    };

    const { data: existing, error: readError } = await admin
      .from("social_accounts")
      .select("id, display_name")
      .eq("workspace_id", input.workspaceId)
      .eq("platform", input.platform)
      .eq("external_account_id", account.externalAccountId)
      .maybeSingle();
    if (readError) {
      logger.error("accounts.save_failed", { step: "read", platform: input.platform, code: readError.code });
      failed += 1;
      continue;
    }

    let row: { id: string; display_name: string } | null = null;
    if (existing) {
      const { error } = await admin
        .from("social_accounts")
        .update(values)
        .eq("id", existing.id)
        .eq("workspace_id", input.workspaceId);
      if (!error) row = existing;
      else logger.error("accounts.save_failed", { step: "update", platform: input.platform, code: error.code });
    } else {
      const { data, error } = await admin
        .from("social_accounts")
        .insert({
          ...values,
          workspace_id: input.workspaceId,
          platform: input.platform,
          external_account_id: account.externalAccountId,
          display_name: (account.displayName || account.username || "Account").slice(0, MAX_NAME_LENGTH),
        })
        .select("id, display_name")
        .single();
      if (!error) row = data;
      else logger.error("accounts.save_failed", { step: "insert", platform: input.platform, code: error.code });
    }
    if (!row) {
      failed += 1;
      continue;
    }

    try {
      await storeCredentials({ socialAccountId: row.id, workspaceId: input.workspaceId, tokens }, { admin });
    } catch (error) {
      logger.error("accounts.save_failed", {
        step: "credentials",
        platform: input.platform,
        socialAccountId: row.id,
        error: toSocialApiError(error, input.platform).toJSON(),
      });
      // An account without credentials cannot do anything: a new one is removed again,
      // an existing one asks for a reconnect.
      if (existing) {
        await admin
          .from("social_accounts")
          .update({ status: "needs_reauth", last_error: "The new login could not be saved. Reconnect the account." })
          .eq("id", row.id)
          .eq("workspace_id", input.workspaceId);
      } else {
        await admin.from("social_accounts").delete().eq("id", row.id).eq("workspace_id", input.workspaceId);
      }
      failed += 1;
      continue;
    }

    if (capabilities.webhooks) {
      await subscribeWebhooks({
        socialAccountId: row.id,
        workspaceId: input.workspaceId,
        platform: input.platform,
        externalAccountId: account.externalAccountId,
        accessToken: tokens.accessToken,
        grantedScopes: tokens.scopes,
        metadata: account.metadata,
      });
    }

    await logActivity(
      { workspaceId: input.workspaceId, actorId: input.userId, actorType: "user" },
      existing ? "social_account.reconnected" : "social_account.connected",
      { type: "social_account", id: row.id },
      { platform: input.platform, accountType: account.accountType, grantedScopes: tokens.scopes.length },
    );

    saved.push({
      id: row.id,
      externalAccountId: account.externalAccountId,
      displayName: row.display_name,
      reconnected: Boolean(existing),
    });
  }

  return { saved, failed };
}

// ---------------------------------------------------------------------------
// Disconnecting
// ---------------------------------------------------------------------------

/** Pending publishing jobs of an account cannot run without it: they are cancelled, not left to fail. */
async function cancelPendingJobs(
  admin: AdminSupabaseClient,
  ref: { workspaceId: string; accountId: string },
  reason: string,
): Promise<number> {
  const { data, error } = await admin
    .from("scheduled_posts")
    .update({ status: "cancelled", last_error_message: reason })
    .eq("workspace_id", ref.workspaceId)
    .eq("social_account_id", ref.accountId)
    .in("status", ["pending", "retry_wait"])
    .select("id");
  if (error) {
    logger.error("accounts.cancel_jobs_failed", { socialAccountId: ref.accountId, code: error.code });
    return 0;
  }
  return data?.length ?? 0;
}

async function markDisconnected(
  admin: AdminSupabaseClient,
  ref: { workspaceId: string; accountId: string },
  note: string | null,
): Promise<boolean> {
  const { error } = await admin
    .from("social_accounts")
    .update({ status: "disconnected", token_expires_at: null, last_error: note })
    .eq("id", ref.accountId)
    .eq("workspace_id", ref.workspaceId);
  if (error) {
    logger.error("accounts.disconnect_failed", { socialAccountId: ref.accountId, code: error.code });
    return false;
  }
  return true;
}

export type DisconnectAccountResult = {
  ok: boolean;
  /** True when the platform confirmed that it removed this app's access. */
  revoked: boolean;
  cancelledJobs: number;
};

/**
 * Removes this app's access to one account: stops Page webhooks where possible, revokes at
 * the platform when it has a revoke endpoint, deletes the credentials, marks the account
 * `disconnected` and cancels its pending publishing jobs. The row itself stays, because
 * published posts and statistics point at it.
 *
 * The caller has verified that the account belongs to `workspaceId`.
 */
export async function disconnectAccount(
  input: { workspaceId: string; accountId: string; platform: string },
  deps: WorkerDeps = {},
): Promise<DisconnectAccountResult> {
  const admin = deps.admin ?? createAdminClient();
  const ref = { socialAccountId: input.accountId, workspaceId: input.workspaceId };

  if (input.platform === "facebook") {
    // Facebook has no revoke for a Page token; unsubscribing stops the event stream.
    try {
      await unsubscribeFacebookPageWebhooks(await getAdapterContext(ref, { admin }));
    } catch (error) {
      logger.info("accounts.webhook_unsubscribe_skipped", {
        socialAccountId: input.accountId,
        error: toSocialApiError(error, "facebook").toJSON(),
      });
    }
  }

  let revoked = false;
  try {
    ({ revoked } = await revokeAndDeleteCredentials(ref, { admin }));
  } catch (error) {
    logger.error("accounts.disconnect_failed", {
      socialAccountId: input.accountId,
      error: toSocialApiError(error).toJSON(),
    });
    return { ok: false, revoked: false, cancelledJobs: 0 };
  }

  const ok = await markDisconnected(admin, { workspaceId: input.workspaceId, accountId: input.accountId }, null);
  const cancelledJobs = ok
    ? await cancelPendingJobs(
        admin,
        { workspaceId: input.workspaceId, accountId: input.accountId },
        "The account was disconnected.",
      )
    : 0;
  return { ok, revoked, cancelledJobs };
}

// ---------------------------------------------------------------------------
// Meta data-deletion request
// ---------------------------------------------------------------------------

const META_PLATFORMS = ["facebook", "instagram"];

/**
 * Deletes what the app holds for a Meta user who removed the app: the stored credentials of
 * every account connected with that login, in every workspace. Accounts are matched by the
 * platform's own id (an Instagram professional account) or by `metadata.metaUserId` when the
 * connect flow recorded the login's id.
 *
 * `userId` comes from a `signed_request` whose signature was verified by the caller.
 */
export async function deleteMetaUserData(
  input: { userId: string; confirmationCode: string },
  deps: WorkerDeps = {},
): Promise<{ accounts: number }> {
  const admin = deps.admin ?? createAdminClient();
  const columns = "id, workspace_id, platform";

  const [byAccountId, byLoginId] = await Promise.all([
    admin.from("social_accounts").select(columns).in("platform", META_PLATFORMS).eq("external_account_id", input.userId),
    admin
      .from("social_accounts")
      .select(columns)
      .in("platform", META_PLATFORMS)
      .filter("metadata->>metaUserId", "eq", input.userId),
  ]);
  if (byAccountId.error || byLoginId.error) {
    throw new Error("The accounts of a data-deletion request could not be read.");
  }

  const accounts = new Map<string, { id: string; workspace_id: string; platform: string }>();
  for (const row of [...(byAccountId.data ?? []), ...(byLoginId.data ?? [])]) accounts.set(row.id, row);

  for (const account of accounts.values()) {
    const ref = { workspaceId: account.workspace_id, accountId: account.id };
    await deleteCredentials({ socialAccountId: account.id, workspaceId: account.workspace_id }, { admin });
    await markDisconnected(admin, ref, "Access was removed in the Meta account. Connect the account again to use it.");
    await cancelPendingJobs(admin, ref, "The account's access was removed at Meta.");
    await logActivity(
      { workspaceId: account.workspace_id, actorId: null, actorType: "webhook" },
      "social_account.data_deletion_requested",
      { type: "social_account", id: account.id },
      { platform: account.platform, confirmationCode: input.confirmationCode },
    );
  }

  return { accounts: accounts.size };
}

// ---------------------------------------------------------------------------
// Cron: refresh-tokens
// ---------------------------------------------------------------------------

/** Credentials that expire within this window are looked at (LinkedIn: warn at 14 days). */
export const REFRESH_SCAN_WINDOW_DAYS = 14;
/** A connection that cannot be renewed gets a second warning this close to its end. */
export const FINAL_WARNING_DAYS = 3;
const PAGE_SIZE = 200;
/** Stop taking new accounts after this long; the route allows 300 seconds. */
const TIME_BUDGET_MS = 240_000;

export type RefreshTokensDeps = WorkerDeps & {
  now?: () => Date;
  /** Defaults to `refreshCredentials` from lib/social/oauth/tokens. */
  refresh?: (ref: { socialAccountId: string; workspaceId: string }) => Promise<RefreshOutcome>;
  /** Defaults to the registry (adapter exists and the platform is enabled). */
  isAvailable?: (platform: PlatformId) => boolean;
};

type DueCredential = {
  social_account_id: string;
  workspace_id: string;
  access_token_expires_at: string | null;
  last_refreshed_at: string | null;
  created_at: string;
};

type DueAccount = {
  id: string;
  workspace_id: string;
  platform: string;
  status: string;
  display_name: string;
  username: string | null;
};

type WorkspaceAudience = { slug: string | null; managers: string[] };

async function loadAudience(admin: AdminSupabaseClient, workspaceId: string): Promise<WorkspaceAudience> {
  const [workspace, members] = await Promise.all([
    admin.from("workspaces").select("slug").eq("id", workspaceId).maybeSingle(),
    admin
      .from("workspace_members")
      .select("user_id")
      .eq("workspace_id", workspaceId)
      .eq("status", "active")
      .in("role", ["owner", "admin"]),
  ]);
  return {
    slug: workspace.data?.slug ?? null,
    managers: (members.data ?? []).map((member) => member.user_id),
  };
}

/**
 * Hourly job. For every credential that expires soon:
 * - refreshes it when the platform allows (Instagram, YouTube, LinkedIn partners);
 * - when the platform refuses, the account is `needs_reauth` (set by `refreshCredentials`)
 *   and the owners and admins get one notification;
 * - when there is nothing to refresh with, the account becomes `expiring_soon` with a
 *   warning at 14 and at 3 days, and `needs_reauth` once the token has expired.
 *
 * Idempotent: the refresh takes a per-account lock and every notification has a dedupe key
 * tied to the token it is about, so overlapping runs produce one notification.
 *
 * Not done here: tokens without an expiry date (Facebook Pages) are not test-called,
 * because the adapter contract has no "validate token" call. They are caught on first use.
 */
export async function runRefreshTokens(
  ctx: CronJobContext,
  deps: RefreshTokensDeps = {},
): Promise<CronJobStats> {
  const admin = deps.admin ?? createAdminClient();
  const now = deps.now?.() ?? new Date();
  const refresh = deps.refresh ?? ((ref) => refreshCredentials(ref, { admin }));
  const isAvailable = deps.isAvailable ?? isPlatformAvailable;
  const horizon = new Date(now.getTime() + REFRESH_SCAN_WINDOW_DAYS * DAY_MS).toISOString();

  const stats = {
    checked: 0,
    refreshed: 0,
    notDue: 0,
    locked: 0,
    needsReauth: 0,
    expiringSoon: 0,
    failed: 0,
    skipped: 0,
    notifications: 0,
    stoppedEarly: false,
  };
  const audiences = new Map<string, WorkspaceAudience>();

  async function tell(
    account: DueAccount,
    payload: { type: string; severity: "warning" | "error"; title: string; body: string; dedupeKey: string },
  ): Promise<void> {
    let audience = audiences.get(account.workspace_id);
    if (!audience) {
      audience = await loadAudience(admin, account.workspace_id);
      audiences.set(account.workspace_id, audience);
    }
    const result = await notify(audience.managers, {
      workspaceId: account.workspace_id,
      type: payload.type,
      severity: payload.severity,
      title: payload.title,
      body: payload.body,
      entityType: "social_account",
      entityId: account.id,
      actionUrl: audience.slug ? routes.workspace(audience.slug).accounts() : null,
      dedupeKey: payload.dedupeKey,
    });
    if (result.ok) stats.notifications += result.recipients;
  }

  async function reportNeedsReauth(account: DueAccount, credential: DueCredential, reason: string | null) {
    stats.needsReauth += 1;
    // One notification per stored token: a reconnect stores a new one and starts a new episode.
    const episode = credential.last_refreshed_at ?? credential.created_at;
    await logActivity(
      { workspaceId: account.workspace_id, actorId: null, actorType: "system" },
      "social_account.needs_reauth",
      { type: "social_account", id: account.id },
      { platform: account.platform, reason },
    );
    await tell(account, {
      type: "account.needs_reauth",
      severity: "error",
      title: `${platformLabel(account.platform)} ${accountHandle(account)} needs to be reconnected`,
      body: "The platform no longer accepts the saved login. Posts for this account are paused until an owner or admin reconnects it.",
      dedupeKey: `account.needs_reauth:${account.id}:${episode}`,
    });
  }

  let afterId: string | null = null;
  scan: for (;;) {
    let query = admin
      .from("social_account_credentials")
      .select("social_account_id, workspace_id, access_token_expires_at, last_refreshed_at, created_at")
      .not("access_token_expires_at", "is", null)
      .lte("access_token_expires_at", horizon)
      .order("social_account_id", { ascending: true })
      .limit(PAGE_SIZE);
    if (afterId !== null) query = query.gt("social_account_id", afterId);
    const { data: credentials, error } = await query;
    if (error) throw new Error("The credentials that expire soon could not be listed.");
    if (!credentials || credentials.length === 0) break;
    afterId = credentials[credentials.length - 1]?.social_account_id ?? null;

    const { data: accounts, error: accountsError } = await admin
      .from("social_accounts")
      .select("id, workspace_id, platform, status, display_name, username")
      .in(
        "id",
        credentials.map((credential) => credential.social_account_id),
      )
      .in("status", ["active", "expiring_soon"]);
    if (accountsError) throw new Error("The accounts of expiring credentials could not be listed.");
    const accountsById = new Map((accounts ?? []).map((account) => [account.id, account]));

    for (const credential of credentials) {
      const account = accountsById.get(credential.social_account_id);
      // The credential row decides the workspace; an account row that disagrees is ignored.
      if (!account || account.workspace_id !== credential.workspace_id) continue;
      if (ctx.elapsedMs() > TIME_BUDGET_MS) {
        stats.stoppedEarly = true;
        break scan;
      }
      if (!isPlatformId(account.platform) || !isAvailable(account.platform)) {
        stats.skipped += 1;
        continue;
      }
      stats.checked += 1;

      let outcome: RefreshOutcome;
      try {
        outcome = await refresh({ socialAccountId: account.id, workspaceId: account.workspace_id });
      } catch (cause) {
        stats.failed += 1;
        logger.error("accounts.refresh_crashed", {
          socialAccountId: account.id,
          platform: account.platform,
          error: toSocialApiError(cause, account.platform).toJSON(),
        });
        continue;
      }

      if (outcome.status === "refreshed") {
        stats.refreshed += 1;
      } else if (outcome.status === "locked") {
        stats.locked += 1;
      } else if (outcome.status === "not_due") {
        stats.notDue += 1;
      } else if (outcome.status === "needs_reauth") {
        await reportNeedsReauth(account, credential, outcome.error.code);
      } else if (outcome.status === "failed") {
        stats.failed += 1;
        await logActivity(
          { workspaceId: account.workspace_id, actorId: null, actorType: "system" },
          "social_account.token_refresh_failed",
          { type: "social_account", id: account.id },
          { platform: account.platform, category: outcome.error.category, reason: outcome.error.code },
        );
      } else {
        // not_supported: nothing can renew this token. Warn, then ask for a reconnect.
        const expiresAt = new Date(credential.access_token_expires_at ?? "");
        if (Number.isNaN(expiresAt.getTime())) continue;
        const msLeft = expiresAt.getTime() - now.getTime();
        const byAccount = { id: account.id, workspace: account.workspace_id };

        if (msLeft <= 0) {
          await admin
            .from("social_accounts")
            .update({
              status: "needs_reauth",
              last_error: "The login of this account has expired. Reconnect the account.",
            })
            .eq("id", byAccount.id)
            .eq("workspace_id", byAccount.workspace);
          await reportNeedsReauth(account, credential, "token_expired");
          continue;
        }

        stats.expiringSoon += 1;
        if (account.status !== "expiring_soon") {
          await admin
            .from("social_accounts")
            .update({ status: "expiring_soon" })
            .eq("id", byAccount.id)
            .eq("workspace_id", byAccount.workspace);
        }
        const daysLeft = Math.max(1, Math.ceil(msLeft / DAY_MS));
        const threshold = daysLeft <= FINAL_WARNING_DAYS ? FINAL_WARNING_DAYS : REFRESH_SCAN_WINDOW_DAYS;
        await tell(account, {
          type: "account.expiring_soon",
          severity: "warning",
          title: `${platformLabel(account.platform)} ${accountHandle(account)} must be reconnected within ${daysLeft} ${daysLeft === 1 ? "day" : "days"}`,
          body: `${platformLabel(account.platform)} does not let this connection be renewed automatically. Reconnect the account before it expires to keep publishing.`,
          dedupeKey: `account.expiring_soon:${account.id}:${credential.access_token_expires_at}:${threshold}`,
        });
      }
    }

    if (credentials.length < PAGE_SIZE) break;
  }

  return stats;
}
