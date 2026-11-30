import "server-only";

import { z } from "zod";

import { isPlatformId, type PlatformId } from "@/config/platforms";
import { logger } from "@/lib/logger";
import {
  EncryptionError,
  decryptSecret,
  encryptSecret,
  getCiphertextKeyVersion,
  needsReencryption,
} from "@/lib/security/encryption";
import { createAdminClient, type AdminSupabaseClient } from "@/lib/supabase/admin";

import { SocialApiError, toSocialApiError } from "../errors";
import { getAdapter as getRegisteredAdapter } from "../registry";
import {
  Secret,
  type AdapterContext,
  type ConnectableAccount,
  type Credentials,
  type SocialAdapter,
  type TokenSet,
} from "../types";

import { OAUTH_STATE_TTL_SECONDS } from "./state";

/**
 * THE ONLY module that decrypts social tokens (docs/DATABASE_SCHEMA.md section 7).
 *
 * - Ciphertext lives in `social_account_credentials`, read with the admin client and always
 *   filtered by a trusted `workspace_id`.
 * - Decrypted values leave this module only wrapped in `Secret`.
 * - Refresh takes the per-account lock `refresh_locked_until` with one atomic UPDATE and reads
 *   the tokens from the row that UPDATE returned, so a rotating refresh token is never used twice.
 */

export type TokenDeps = {
  admin?: AdminSupabaseClient;
  now?: () => Date;
  /** Adapter lookup, for tests. Defaults to the registry. */
  getAdapter?: (platform: PlatformId) => SocialAdapter;
};

/** How long one worker may hold the refresh lock. Longer than any token call can take. */
export const REFRESH_LOCK_SECONDS = 60;
/** A token this close to expiry is not handed to an adapter. */
export const EXPIRY_SKEW_SECONDS = 60;

const DAY = 24 * 60 * 60;

export type TokenPolicy = {
  /**
   * `refresh_token`: a stored refresh token is exchanged (Google; LinkedIn partners only).
   * `access_token`: the access token itself is exchanged for a new one (Instagram).
   * `none`: nothing to refresh; the person reconnects (Facebook Page tokens).
   */
  mode: "refresh_token" | "access_token" | "none";
  /** Refresh when fewer than this many seconds remain. */
  refreshBeforeSeconds: number;
  /** The platform refuses to refresh a token younger than this. */
  minTokenAgeSeconds: number;
};

/** docs/SOCIAL_API_INTEGRATIONS.md section 8. Platforms without an adapter have no entry. */
export const TOKEN_POLICIES: Readonly<Partial<Record<PlatformId, TokenPolicy>>> = {
  // Page tokens have no expiry and there is no refresh grant.
  facebook: { mode: "none", refreshBeforeSeconds: 0, minTokenAgeSeconds: 0 },
  // 60-day token; refresh when fewer than 10 days remain; the token must be at least 24 hours old.
  instagram: { mode: "access_token", refreshBeforeSeconds: 10 * DAY, minTokenAgeSeconds: DAY },
  // Refresh tokens exist only for approved partners; without one the member reconnects.
  linkedin: { mode: "refresh_token", refreshBeforeSeconds: 7 * DAY, minTokenAgeSeconds: 0 },
  // ~1 hour access token: refresh on demand.
  youtube: { mode: "refresh_token", refreshBeforeSeconds: 5 * 60, minTokenAgeSeconds: 0 },
};

const CREDENTIAL_COLUMNS =
  "social_account_id, workspace_id, access_token_ciphertext, refresh_token_ciphertext, token_type, key_version, access_token_expires_at, refresh_token_expires_at, last_refreshed_at, refresh_failure_count, refresh_locked_until, created_at";

type CredentialRow = {
  social_account_id: string;
  workspace_id: string;
  access_token_ciphertext: string;
  refresh_token_ciphertext: string | null;
  token_type: string | null;
  key_version: number;
  access_token_expires_at: string | null;
  refresh_token_expires_at: string | null;
  last_refreshed_at: string | null;
  refresh_failure_count: number;
  refresh_locked_until: string | null;
  created_at: string;
};

type AccountRef = { socialAccountId: string; workspaceId: string };

function toDate(value: string | null): Date | null {
  if (value === null) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function unreadable(cause: unknown): SocialApiError {
  return new SocialApiError({
    category: "unknown",
    code: cause instanceof EncryptionError ? `credentials_${cause.code.toLowerCase()}` : "credentials_unreadable",
    message: "The stored credentials of this account could not be read.",
  });
}

function decryptRow(row: CredentialRow, scopes: readonly string[]): Credentials {
  try {
    return {
      socialAccountId: row.social_account_id,
      workspaceId: row.workspace_id,
      accessToken: new Secret(decryptSecret(row.access_token_ciphertext, row.social_account_id)),
      refreshToken:
        row.refresh_token_ciphertext === null
          ? null
          : new Secret(decryptSecret(row.refresh_token_ciphertext, row.social_account_id)),
      tokenType: row.token_type,
      accessTokenExpiresAt: toDate(row.access_token_expires_at),
      refreshTokenExpiresAt: toDate(row.refresh_token_expires_at),
      scopes: [...scopes],
      obtainedAt: toDate(row.last_refreshed_at) ?? toDate(row.created_at) ?? new Date(0),
    };
  } catch (error) {
    throw unreadable(error);
  }
}

function missingCredentials(): SocialApiError {
  return new SocialApiError({
    category: "auth",
    code: "credentials_missing",
    message: "This account has no stored credentials. Reconnect the account.",
  });
}

async function readRow(admin: AdminSupabaseClient, ref: AccountRef): Promise<CredentialRow | null> {
  const { data, error } = await admin
    .from("social_account_credentials")
    .select(CREDENTIAL_COLUMNS)
    .eq("social_account_id", ref.socialAccountId)
    .eq("workspace_id", ref.workspaceId)
    .maybeSingle();
  if (error) {
    throw new SocialApiError({
      category: "unknown",
      code: "credentials_read_failed",
      message: "The stored credentials of this account could not be loaded.",
    });
  }
  return data;
}

type AccountRow = {
  id: string;
  workspace_id: string;
  platform: string;
  external_account_id: string;
  status: string;
  granted_scopes: string[];
  metadata: unknown;
};

async function readAccount(admin: AdminSupabaseClient, ref: AccountRef): Promise<AccountRow> {
  const { data, error } = await admin
    .from("social_accounts")
    .select("id, workspace_id, platform, external_account_id, status, granted_scopes, metadata")
    .eq("id", ref.socialAccountId)
    .eq("workspace_id", ref.workspaceId)
    .maybeSingle();
  if (error || !data) {
    throw new SocialApiError({
      category: "validation",
      code: "account_not_found",
      message: "The social account was not found in this workspace.",
    });
  }
  return data;
}

// ---------------------------------------------------------------------------
// Store / load / delete
// ---------------------------------------------------------------------------

/**
 * Encrypts and saves the tokens of an account (first connect or reconnect), and copies the
 * expiry to `social_accounts.token_expires_at` for the UI. The `social_accounts` row must exist.
 */
export async function storeCredentials(
  input: AccountRef & { tokens: TokenSet },
  deps: TokenDeps = {},
): Promise<void> {
  const admin = deps.admin ?? createAdminClient();
  const now = deps.now?.() ?? new Date();
  const { tokens } = input;

  const accessCiphertext = encryptSecret(tokens.accessToken.reveal(), input.socialAccountId);
  const { error } = await admin.from("social_account_credentials").upsert(
    {
      social_account_id: input.socialAccountId,
      workspace_id: input.workspaceId,
      access_token_ciphertext: accessCiphertext,
      refresh_token_ciphertext:
        tokens.refreshToken === null
          ? null
          : encryptSecret(tokens.refreshToken.reveal(), input.socialAccountId),
      token_type: tokens.tokenType,
      key_version: getCiphertextKeyVersion(accessCiphertext),
      access_token_expires_at: tokens.accessTokenExpiresAt?.toISOString() ?? null,
      refresh_token_expires_at: tokens.refreshTokenExpiresAt?.toISOString() ?? null,
      last_refreshed_at: now.toISOString(),
      refresh_failure_count: 0,
      refresh_locked_until: null,
    },
    { onConflict: "social_account_id" },
  );
  if (error) {
    throw new SocialApiError({
      category: "unknown",
      code: "credentials_write_failed",
      message: "The credentials of this account could not be saved.",
    });
  }

  await admin
    .from("social_accounts")
    .update({ token_expires_at: tokens.accessTokenExpiresAt?.toISOString() ?? null })
    .eq("id", input.socialAccountId)
    .eq("workspace_id", input.workspaceId);
}

/** Decrypted credentials exactly as stored. No refresh. Throws `auth` when there is no row. */
export async function loadCredentials(ref: AccountRef, deps: TokenDeps = {}): Promise<Credentials> {
  const admin = deps.admin ?? createAdminClient();
  const row = await readRow(admin, ref);
  if (!row) throw missingCredentials();
  return decryptRow(row, []);
}

export async function deleteCredentials(ref: AccountRef, deps: TokenDeps = {}): Promise<void> {
  const admin = deps.admin ?? createAdminClient();
  const { error } = await admin
    .from("social_account_credentials")
    .delete()
    .eq("social_account_id", ref.socialAccountId)
    .eq("workspace_id", ref.workspaceId);
  if (error) {
    throw new SocialApiError({
      category: "unknown",
      code: "credentials_delete_failed",
      message: "The credentials of this account could not be deleted.",
    });
  }
}

/**
 * Disconnect: asks the platform to revoke access when it has a revoke endpoint, then deletes
 * the credentials row whatever the platform answered. Returns whether the platform revoke worked.
 */
export async function revokeAndDeleteCredentials(
  ref: AccountRef,
  deps: TokenDeps = {},
): Promise<{ revoked: boolean }> {
  const admin = deps.admin ?? createAdminClient();
  let revoked = false;
  try {
    const account = await readAccount(admin, ref);
    const row = await readRow(admin, ref);
    if (row && isPlatformId(account.platform)) {
      // Disconnecting must work for a platform that was switched off.
      const adapter = deps.getAdapter
        ? deps.getAdapter(account.platform)
        : getRegisteredAdapter(account.platform, { includeDisabled: true });
      if (adapter.revoke) {
        await adapter.revoke(decryptRow(row, account.granted_scopes));
        revoked = true;
      }
    }
  } catch (error) {
    // A failed revoke must not keep the tokens in our database.
    logger.warn("social.tokens.revoke_failed", {
      socialAccountId: ref.socialAccountId,
      error: toSocialApiError(error).toJSON(),
    });
  }
  await deleteCredentials(ref, { ...deps, admin });
  return { revoked };
}

// ---------------------------------------------------------------------------
// Refresh
// ---------------------------------------------------------------------------

export type RefreshOutcome =
  | { status: "refreshed"; accessTokenExpiresAt: Date | null }
  /** The token is not close enough to expiry (or too young to be refreshed). */
  | { status: "not_due" }
  /** The platform has no refresh for this account. */
  | { status: "not_supported" }
  /** Another worker holds the refresh lock. */
  | { status: "locked" }
  /** The platform refused: the account is now `needs_reauth`. */
  | { status: "needs_reauth"; error: SocialApiError }
  /** A temporary failure. The stored tokens are unchanged. */
  | { status: "failed"; error: SocialApiError };

function isDue(row: CredentialRow, policy: TokenPolicy, now: Date): boolean {
  const expiresAt = toDate(row.access_token_expires_at);
  if (expiresAt === null) return false;
  if (expiresAt.getTime() - now.getTime() > policy.refreshBeforeSeconds * 1000) return false;
  const obtainedAt = toDate(row.last_refreshed_at) ?? toDate(row.created_at);
  if (obtainedAt && now.getTime() - obtainedAt.getTime() < policy.minTokenAgeSeconds * 1000) return false;
  return true;
}

function canRefresh(row: CredentialRow, policy: TokenPolicy | undefined, adapter: SocialAdapter): boolean {
  if (!policy || policy.mode === "none" || !adapter.refreshToken) return false;
  if (policy.mode === "refresh_token" && row.refresh_token_ciphertext === null) return false;
  return true;
}

/** One atomic UPDATE per case; the returned row is the current one. Null: someone else holds the lock. */
async function acquireRefreshLock(
  admin: AdminSupabaseClient,
  ref: AccountRef,
  now: Date,
): Promise<CredentialRow | null> {
  const lockedUntil = new Date(now.getTime() + REFRESH_LOCK_SECONDS * 1000).toISOString();

  const free = await admin
    .from("social_account_credentials")
    .update({ refresh_locked_until: lockedUntil })
    .eq("social_account_id", ref.socialAccountId)
    .eq("workspace_id", ref.workspaceId)
    .is("refresh_locked_until", null)
    .select(CREDENTIAL_COLUMNS)
    .maybeSingle();
  if (free.data) return free.data;

  // A lock whose time has passed belongs to a worker that died.
  const stale = await admin
    .from("social_account_credentials")
    .update({ refresh_locked_until: lockedUntil })
    .eq("social_account_id", ref.socialAccountId)
    .eq("workspace_id", ref.workspaceId)
    .lt("refresh_locked_until", now.toISOString())
    .select(CREDENTIAL_COLUMNS)
    .maybeSingle();
  return stale.data ?? null;
}

async function markNeedsReauth(admin: AdminSupabaseClient, ref: AccountRef, message: string): Promise<void> {
  await admin
    .from("social_accounts")
    .update({ status: "needs_reauth", last_error: message })
    .eq("id", ref.socialAccountId)
    .eq("workspace_id", ref.workspaceId);
}

/**
 * Refreshes the tokens of one account when they are due (or always with `force`).
 * Safe to call from several workers at once.
 */
export async function refreshCredentials(
  ref: AccountRef & { force?: boolean },
  deps: TokenDeps = {},
): Promise<RefreshOutcome> {
  const admin = deps.admin ?? createAdminClient();
  const now = deps.now?.() ?? new Date();

  const account = await readAccount(admin, ref);
  if (!isPlatformId(account.platform)) return { status: "not_supported" };
  const adapter = (deps.getAdapter ?? getRegisteredAdapter)(account.platform);
  const policy = TOKEN_POLICIES[account.platform];

  const current = await readRow(admin, ref);
  if (!current) {
    const error = missingCredentials();
    await markNeedsReauth(admin, ref, error.message);
    return { status: "needs_reauth", error };
  }
  if (!policy || !canRefresh(current, policy, adapter)) return { status: "not_supported" };
  if (!ref.force && !isDue(current, policy, now)) return { status: "not_due" };

  const locked = await acquireRefreshLock(admin, ref, now);
  if (!locked) return { status: "locked" };

  const release = { refresh_locked_until: null };
  const byAccount = <T extends { eq(column: string, value: string): T }>(query: T): T =>
    query.eq("social_account_id", ref.socialAccountId).eq("workspace_id", ref.workspaceId);

  // The row may have been refreshed by another worker between our read and our lock.
  if (!canRefresh(locked, policy, adapter) || (!ref.force && !isDue(locked, policy, now))) {
    await byAccount(admin.from("social_account_credentials").update(release));
    return { status: "not_due" };
  }

  let fresh: TokenSet;
  try {
    fresh = await adapter.refreshToken!(decryptRow(locked, account.granted_scopes));
  } catch (cause) {
    const error = toSocialApiError(cause, account.platform);
    await byAccount(
      admin
        .from("social_account_credentials")
        .update({ ...release, refresh_failure_count: locked.refresh_failure_count + 1 }),
    );
    logger.warn("social.tokens.refresh_failed", {
      socialAccountId: ref.socialAccountId,
      platform: account.platform,
      error: error.toJSON(),
    });
    if (error.category === "auth") {
      await markNeedsReauth(admin, ref, "The platform no longer accepts the saved login. Reconnect the account.");
      return { status: "needs_reauth", error };
    }
    return { status: "failed", error };
  }

  // Keep the old refresh token when the platform did not send a new one (Google does not rotate).
  const accessCiphertext = encryptSecret(fresh.accessToken.reveal(), ref.socialAccountId);
  const { error: writeError } = await byAccount(
    admin.from("social_account_credentials").update({
      access_token_ciphertext: accessCiphertext,
      ...(fresh.refreshToken === null
        ? {}
        : {
            refresh_token_ciphertext: encryptSecret(fresh.refreshToken.reveal(), ref.socialAccountId),
            refresh_token_expires_at: fresh.refreshTokenExpiresAt?.toISOString() ?? null,
          }),
      token_type: fresh.tokenType ?? locked.token_type,
      key_version: getCiphertextKeyVersion(accessCiphertext),
      access_token_expires_at: fresh.accessTokenExpiresAt?.toISOString() ?? null,
      last_refreshed_at: now.toISOString(),
      refresh_failure_count: 0,
      ...release,
    }),
  );
  if (writeError) {
    // The platform may have rotated the token and we failed to save it. Do not release the
    // lock early: the lock time-out protects the old token from being reused at once.
    const error = new SocialApiError({
      category: "unknown",
      platform: account.platform,
      code: "credentials_write_failed",
      message: "The refreshed credentials could not be saved.",
    });
    return { status: "failed", error };
  }

  await admin
    .from("social_accounts")
    .update({
      token_expires_at: fresh.accessTokenExpiresAt?.toISOString() ?? null,
      ...(account.status === "expiring_soon" ? { status: "active" } : {}),
    })
    .eq("id", ref.socialAccountId)
    .eq("workspace_id", ref.workspaceId);

  return { status: "refreshed", accessTokenExpiresAt: fresh.accessTokenExpiresAt };
}

function isUsable(row: CredentialRow, now: Date): boolean {
  const expiresAt = toDate(row.access_token_expires_at);
  return expiresAt === null || expiresAt.getTime() - now.getTime() > EXPIRY_SKEW_SECONDS * 1000;
}

/**
 * Loads an account with a usable access token, refreshing first when the token is due.
 * This is what the publisher and the sync jobs call before using an adapter.
 *
 * Throws `SocialApiError`:
 * - `auth` when the account needs a reconnect (it is marked `needs_reauth`);
 * - `network` with `retryAfterSeconds` when another worker is refreshing and the current
 *   token has already expired;
 * - the refresh error itself when a refresh failed and the current token has expired.
 */
export async function getAdapterContext(ref: AccountRef, deps: TokenDeps = {}): Promise<AdapterContext> {
  const admin = deps.admin ?? createAdminClient();
  const now = deps.now?.() ?? new Date();
  const scoped: TokenDeps = { ...deps, admin };

  const account = await readAccount(admin, ref);
  if (!isPlatformId(account.platform)) {
    throw new SocialApiError({
      category: "validation",
      code: "unknown_platform",
      message: "This account belongs to a platform the app does not know.",
    });
  }
  const platform = account.platform;
  if (account.status === "needs_reauth" || account.status === "disconnected") {
    throw new SocialApiError({
      category: "auth",
      platform,
      code: `account_${account.status}`,
      message: "This account must be reconnected before it can be used.",
    });
  }

  const outcome = await refreshCredentials(ref, scoped);
  if (outcome.status === "needs_reauth") throw outcome.error;

  const row = await readRow(admin, ref);
  if (!row) throw missingCredentials();

  if (!isUsable(row, now)) {
    if (outcome.status === "locked") {
      throw new SocialApiError({
        category: "network",
        platform,
        code: "refresh_in_progress",
        retryAfterSeconds: REFRESH_LOCK_SECONDS,
        message: "The login of this account is being refreshed. Try again shortly.",
      });
    }
    if (outcome.status === "failed") throw outcome.error;
    // Expired and nothing can refresh it: a person has to reconnect.
    const error = new SocialApiError({
      category: "auth",
      platform,
      code: "token_expired",
      message: "The login of this account has expired. Reconnect the account.",
    });
    await markNeedsReauth(admin, ref, error.message);
    throw error;
  }

  const credentials = decryptRow(row, account.granted_scopes);
  const metadata =
    typeof account.metadata === "object" && account.metadata !== null && !Array.isArray(account.metadata)
      ? (account.metadata as Record<string, unknown>)
      : {};

  return {
    socialAccountId: account.id,
    workspaceId: account.workspace_id,
    platform,
    externalAccountId: account.external_account_id,
    accessToken: credentials.accessToken,
    grantedScopes: account.granted_scopes,
    metadata,
    ...(deps.now ? { now: deps.now } : {}),
  };
}

/** Rotation job: re-encrypts one row with the active key version. Returns false when it was current. */
export async function reencryptCredentials(ref: AccountRef, deps: TokenDeps = {}): Promise<boolean> {
  const admin = deps.admin ?? createAdminClient();
  const row = await readRow(admin, ref);
  if (!row) return false;
  const stale =
    needsReencryption(row.access_token_ciphertext) ||
    (row.refresh_token_ciphertext !== null && needsReencryption(row.refresh_token_ciphertext));
  if (!stale) return false;

  const credentials = decryptRow(row, []);
  const accessCiphertext = encryptSecret(credentials.accessToken.reveal(), ref.socialAccountId);
  const { error } = await admin
    .from("social_account_credentials")
    .update({
      access_token_ciphertext: accessCiphertext,
      refresh_token_ciphertext:
        credentials.refreshToken === null
          ? null
          : encryptSecret(credentials.refreshToken.reveal(), ref.socialAccountId),
      key_version: getCiphertextKeyVersion(accessCiphertext),
    })
    .eq("social_account_id", ref.socialAccountId)
    .eq("workspace_id", ref.workspaceId)
    // Only when nobody refreshed the row in between.
    .eq("access_token_ciphertext", row.access_token_ciphertext);
  if (error) throw unreadable(error);
  return true;
}

// ---------------------------------------------------------------------------
// Pending connection (the user is choosing which Pages or channels to add)
// ---------------------------------------------------------------------------

const storedTokenSetSchema = z.object({
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1).nullable(),
  tokenType: z.string().nullable(),
  accessTokenExpiresAt: z.iso.datetime().nullable(),
  refreshTokenExpiresAt: z.iso.datetime().nullable(),
  scopes: z.array(z.string()),
  obtainedAt: z.iso.datetime(),
});

const storedAccountSchema = z.object({
  externalAccountId: z.string().min(1),
  accountType: z.enum([
    "page",
    "business",
    "creator",
    "profile",
    "organization",
    "channel",
    "bot",
    "phone_number",
    "user",
  ]),
  displayName: z.string(),
  username: z.string().nullable(),
  avatarUrl: z.string().nullable(),
  profileUrl: z.string().nullable(),
  metadata: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
  tokens: storedTokenSetSchema.nullable(),
  unavailableReason: z.string().nullable(),
});

const pendingConnectionSchema = z.object({
  tokens: storedTokenSetSchema,
  accounts: z.array(storedAccountSchema),
});

type StoredTokenSet = z.infer<typeof storedTokenSetSchema>;

function serializeTokenSet(tokens: TokenSet): StoredTokenSet {
  return {
    accessToken: tokens.accessToken.reveal(),
    refreshToken: tokens.refreshToken?.reveal() ?? null,
    tokenType: tokens.tokenType,
    accessTokenExpiresAt: tokens.accessTokenExpiresAt?.toISOString() ?? null,
    refreshTokenExpiresAt: tokens.refreshTokenExpiresAt?.toISOString() ?? null,
    scopes: tokens.scopes,
    obtainedAt: tokens.obtainedAt.toISOString(),
  };
}

function deserializeTokenSet(stored: StoredTokenSet): TokenSet {
  return {
    accessToken: new Secret(stored.accessToken),
    refreshToken: stored.refreshToken === null ? null : new Secret(stored.refreshToken),
    tokenType: stored.tokenType,
    accessTokenExpiresAt: stored.accessTokenExpiresAt === null ? null : new Date(stored.accessTokenExpiresAt),
    refreshTokenExpiresAt:
      stored.refreshTokenExpiresAt === null ? null : new Date(stored.refreshTokenExpiresAt),
    scopes: stored.scopes,
    obtainedAt: new Date(stored.obtainedAt),
  };
}

export type PendingConnection = { tokens: TokenSet; accounts: ConnectableAccount[] };

/**
 * Keeps the token set of a finished OAuth exchange, encrypted, on its (already consumed)
 * `oauth_states` row while the user picks accounts. Gives the user a fresh 10 minutes.
 */
export async function savePendingConnection(
  input: { stateId: string; userId: string; workspaceId: string } & PendingConnection,
  deps: TokenDeps = {},
): Promise<{ expiresAt: Date }> {
  const admin = deps.admin ?? createAdminClient();
  const now = deps.now?.() ?? new Date();
  const expiresAt = new Date(now.getTime() + OAUTH_STATE_TTL_SECONDS * 1000);

  const payload = JSON.stringify({
    tokens: serializeTokenSet(input.tokens),
    accounts: input.accounts.map((account) => ({
      ...account,
      tokens: account.tokens === null ? null : serializeTokenSet(account.tokens),
    })),
  });

  const { data, error } = await admin
    .from("oauth_states")
    .update({
      pending_payload_ciphertext: encryptSecret(payload, input.stateId),
      expires_at: expiresAt.toISOString(),
    })
    .eq("id", input.stateId)
    .eq("user_id", input.userId)
    .eq("workspace_id", input.workspaceId)
    .select("id")
    .maybeSingle();
  if (error || !data) {
    throw new SocialApiError({
      category: "unknown",
      code: "pending_connection_write_failed",
      message: "The connection could not be kept for account selection.",
    });
  }
  return { expiresAt };
}

/** Null when there is nothing pending for this user and workspace, or it has expired. */
export async function loadPendingConnection(
  input: { stateId: string; userId: string; workspaceId: string },
  deps: TokenDeps = {},
): Promise<(PendingConnection & { platform: PlatformId }) | null> {
  const admin = deps.admin ?? createAdminClient();
  const now = deps.now?.() ?? new Date();

  const { data: row } = await admin
    .from("oauth_states")
    .select("id, platform, pending_payload_ciphertext, expires_at")
    .eq("id", input.stateId)
    .eq("user_id", input.userId)
    .eq("workspace_id", input.workspaceId)
    .maybeSingle();
  if (!row || row.pending_payload_ciphertext === null || !isPlatformId(row.platform)) return null;
  const expiresAt = toDate(row.expires_at);
  if (!expiresAt || expiresAt.getTime() <= now.getTime()) return null;

  let parsed: z.infer<typeof pendingConnectionSchema>;
  try {
    parsed = pendingConnectionSchema.parse(JSON.parse(decryptSecret(row.pending_payload_ciphertext, row.id)));
  } catch (error) {
    throw unreadable(error);
  }
  return {
    platform: row.platform,
    tokens: deserializeTokenSet(parsed.tokens),
    accounts: parsed.accounts.map((account) => ({
      ...account,
      tokens: account.tokens === null ? null : deserializeTokenSet(account.tokens),
    })),
  };
}

/** Removes the pending token set once the user has chosen (or cancelled). */
export async function clearPendingConnection(
  input: { stateId: string; userId: string; workspaceId: string },
  deps: TokenDeps = {},
): Promise<void> {
  const admin = deps.admin ?? createAdminClient();
  await admin
    .from("oauth_states")
    .update({ pending_payload_ciphertext: null })
    .eq("id", input.stateId)
    .eq("user_id", input.userId)
    .eq("workspace_id", input.workspaceId);
}
