import "server-only";

import { createHash, randomBytes } from "node:crypto";

/** PKCE (RFC 7636) and OAuth `state` helpers. Pure apart from the random source. */

/** 32 random bytes as base64url (43 characters): the `state` value sent to the platform. */
export function generateState(): string {
  return randomBytes(32).toString("base64url");
}

/** Lower-case hex SHA-256, the form stored in `oauth_states.state_hash`. */
export function hashState(state: string): string {
  return createHash("sha256").update(state, "utf8").digest("hex");
}

/** 64 random bytes as base64url: 86 characters, inside the 43–128 range RFC 7636 allows. */
export function generateCodeVerifier(): string {
  return randomBytes(64).toString("base64url");
}

/** `S256` challenge: base64url(SHA-256(verifier)) without padding. */
export function computeCodeChallenge(codeVerifier: string): string {
  return createHash("sha256").update(codeVerifier, "ascii").digest("base64url");
}

export const CODE_CHALLENGE_METHOD = "S256";
