import "server-only";

import { createHash, randomBytes } from "node:crypto";

/**
 * Invitation tokens. The raw token exists only in the invitation link; the database keeps
 * the lower-case hex SHA-256 of it (`workspace_invitations.token_hash`), which is what
 * the `accept_invitation` database function compares against.
 */

const TOKEN_BYTES = 32;

/** Lower-case hex SHA-256 of the raw token (UTF-8). */
export function hashInvitationToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** A new random token (256 bits, base64url) and the hash to store. */
export function generateInvitationToken(): { token: string; tokenHash: string } {
  const token = randomBytes(TOKEN_BYTES).toString("base64url");
  return { token, tokenHash: hashInvitationToken(token) };
}

/** How long an invitation stays valid. Same as the column default. */
export const INVITATION_TTL_DAYS = 7;

export function invitationExpiry(now: Date = new Date()): Date {
  return new Date(now.getTime() + INVITATION_TTL_DAYS * 24 * 60 * 60 * 1000);
}
