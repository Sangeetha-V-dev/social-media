import "server-only";

import { randomUUID } from "node:crypto";

import type { PlatformId } from "@/config/platforms";
import { decryptSecret, encryptSecret } from "@/lib/security/encryption";
import { createAdminClient, type AdminSupabaseClient } from "@/lib/supabase/admin";

import { computeCodeChallenge, generateCodeVerifier, generateState, hashState } from "./pkce";

/**
 * OAuth `state` records (docs/SECURITY_ARCHITECTURE.md section 5).
 *
 * - The state is 32 random bytes. Only its SHA-256 is stored.
 * - Bound to the user and workspace that started the connect flow.
 * - Single use: consuming is one atomic UPDATE, so two callbacks cannot both win.
 * - Expires after 10 minutes.
 * - The PKCE verifier is stored encrypted, bound to the state row.
 */

export const OAUTH_STATE_TTL_SECONDS = 10 * 60;

export type OAuthStateDeps = {
  admin?: AdminSupabaseClient;
  now?: () => Date;
};

export type CreateOAuthStateInput = {
  userId: string;
  workspaceId: string;
  platform: PlatformId;
  /** Relative path to return to after the connect flow. Anything else is dropped. */
  redirectTo?: string | null;
  /** Create a PKCE verifier (only for platforms that support PKCE). */
  usePkce: boolean;
};

export type CreatedOAuthState = {
  /** Send this to the platform. It is not stored anywhere in clear text. */
  state: string;
  /** `S256` challenge to send to the platform, or null without PKCE. */
  codeChallenge: string | null;
  expiresAt: Date;
};

export type ConsumeFailureReason =
  | "not_found"
  | "expired"
  | "already_used"
  | "user_mismatch"
  | "platform_mismatch";

export type ConsumedOAuthState =
  | {
      ok: true;
      stateId: string;
      userId: string;
      workspaceId: string;
      platform: PlatformId;
      codeVerifier: string | null;
      redirectTo: string | null;
    }
  | { ok: false; reason: ConsumeFailureReason };

function safeRelativePath(value: string | null | undefined): string | null {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return null;
  return value;
}

export async function createOAuthState(
  input: CreateOAuthStateInput,
  deps: OAuthStateDeps = {},
): Promise<CreatedOAuthState> {
  const admin = deps.admin ?? createAdminClient();
  const now = deps.now?.() ?? new Date();

  const id = randomUUID();
  const state = generateState();
  const codeVerifier = input.usePkce ? generateCodeVerifier() : null;
  const expiresAt = new Date(now.getTime() + OAUTH_STATE_TTL_SECONDS * 1000);

  const { error } = await admin.from("oauth_states").insert({
    id,
    state_hash: hashState(state),
    workspace_id: input.workspaceId,
    user_id: input.userId,
    platform: input.platform,
    code_verifier_ciphertext: codeVerifier === null ? null : encryptSecret(codeVerifier, id),
    redirect_to: safeRelativePath(input.redirectTo),
    expires_at: expiresAt.toISOString(),
  });
  if (error) {
    throw new Error("The connection could not be started: the OAuth state was not saved.");
  }

  return {
    state,
    codeChallenge: codeVerifier === null ? null : computeCodeChallenge(codeVerifier),
    expiresAt,
  };
}

const STATE_COLUMNS =
  "id, workspace_id, user_id, platform, code_verifier_ciphertext, redirect_to, expires_at, consumed_at";

/**
 * Consumes a state returned by the platform. The caller passes the user of the CURRENT
 * verified session and the platform of the callback route.
 *
 * The row is marked used before the user is compared, so a state presented by the wrong
 * user is burned and cannot be tried again.
 */
export async function consumeOAuthState(
  input: { state: string; userId: string; platform: PlatformId },
  deps: OAuthStateDeps = {},
): Promise<ConsumedOAuthState> {
  if (typeof input.state !== "string" || input.state.length < 20 || input.state.length > 512) {
    return { ok: false, reason: "not_found" };
  }
  const admin = deps.admin ?? createAdminClient();
  const nowIso = (deps.now?.() ?? new Date()).toISOString();
  const stateHash = hashState(input.state);

  const { data: row, error } = await admin
    .from("oauth_states")
    .update({ consumed_at: nowIso })
    .eq("state_hash", stateHash)
    .is("consumed_at", null)
    .gt("expires_at", nowIso)
    .select(STATE_COLUMNS)
    .maybeSingle();
  if (error) {
    throw new Error("The OAuth state could not be checked.");
  }

  if (!row) {
    // Nothing was consumed. Find out why, for the audit log and the message shown.
    const { data: existing } = await admin
      .from("oauth_states")
      .select("consumed_at, expires_at")
      .eq("state_hash", stateHash)
      .maybeSingle();
    if (!existing) return { ok: false, reason: "not_found" };
    if (existing.consumed_at !== null) return { ok: false, reason: "already_used" };
    return { ok: false, reason: "expired" };
  }

  if (row.user_id !== input.userId) return { ok: false, reason: "user_mismatch" };
  if (row.platform !== input.platform) return { ok: false, reason: "platform_mismatch" };

  return {
    ok: true,
    stateId: row.id,
    userId: row.user_id,
    workspaceId: row.workspace_id,
    platform: input.platform,
    codeVerifier:
      row.code_verifier_ciphertext === null ? null : decryptSecret(row.code_verifier_ciphertext, row.id),
    redirectTo: safeRelativePath(row.redirect_to),
  };
}
