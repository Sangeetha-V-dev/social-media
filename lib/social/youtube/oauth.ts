import "server-only";

import { requireEnv } from "@/config/env";

import { SocialApiError } from "../errors";
import { Secret, type ConnectableAccount, type Credentials, type TokenSet } from "../types";

import { googleCall, googleRaw } from "./client";
import { GOOGLE_AUTHORIZE_URL, GOOGLE_REVOKE_URL, GOOGLE_TOKEN_URL, YOUTUBE_API_BASE, YOUTUBE_SCOPES } from "./constants";
import { googleTokenSchema, mapYouTubeChannel, youtubeChannelListSchema } from "./mappers";

/**
 * Google OAuth 2.0 for web server apps (checked 2026-11-29):
 * https://developers.google.com/identity/protocols/oauth2/web-server
 *
 * - `access_type=offline` + `prompt=consent` so every connect returns a refresh token
 *   (Google sends it only on the first authorisation otherwise).
 * - No PKCE: `code_challenge` is documented for installed apps only, not for the web-server
 *   flow with a client secret (UNVERIFIED for web apps, so it is not sent).
 * - Access tokens last about an hour and are refreshed on demand. The refresh token does not
 *   rotate. It dies when unused for six months, after 7 days if the consent screen is in
 *   "Testing", when the person revokes access, or when more than 100 exist for the account.
 * - People can untick individual scopes: the granted `scope` is stored and drives capabilities.
 */

export function getYouTubeAuthorizationUrl(input: { state: string; redirectUri: string }): string {
  const url = new URL(GOOGLE_AUTHORIZE_URL);
  url.searchParams.set("client_id", requireEnv("GOOGLE_CLIENT_ID"));
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", YOUTUBE_SCOPES.join(" "));
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("include_granted_scopes", "true");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("state", input.state);
  return url.toString();
}

async function requestToken(form: Record<string, string>): Promise<{ token: ReturnType<typeof googleTokenSchema.parse>; now: Date }> {
  const now = new Date();
  const token = await googleCall(
    {
      method: "POST",
      url: GOOGLE_TOKEN_URL,
      pathTemplate: "/token",
      body: {
        type: "form",
        value: {
          ...form,
          client_id: requireEnv("GOOGLE_CLIENT_ID"),
          client_secret: requireEnv("GOOGLE_CLIENT_SECRET"),
        },
      },
    },
    googleTokenSchema,
  );
  return { token, now };
}

function splitScopes(scope: string | undefined): string[] {
  return (scope ?? "").split(/\s+/).filter(Boolean);
}

export async function exchangeYouTubeCode(input: { code: string; redirectUri: string }): Promise<TokenSet> {
  const { token, now } = await requestToken({
    grant_type: "authorization_code",
    code: input.code,
    redirect_uri: input.redirectUri,
  });
  if (!token.refresh_token) {
    // Without it the connection would silently die after an hour.
    throw new SocialApiError({
      category: "auth",
      platform: "youtube",
      code: "no_refresh_token",
      endpoint: "/token",
      message: "Google did not return a refresh token. Remove the app's access in the Google account and connect again.",
    });
  }
  return {
    accessToken: new Secret(token.access_token),
    refreshToken: new Secret(token.refresh_token),
    tokenType: "bearer",
    accessTokenExpiresAt: new Date(now.getTime() + token.expires_in * 1000),
    refreshTokenExpiresAt:
      token.refresh_token_expires_in === undefined
        ? null
        : new Date(now.getTime() + token.refresh_token_expires_in * 1000),
    scopes: splitScopes(token.scope),
    obtainedAt: now,
  };
}

/** `invalid_grant` (revoked or expired refresh token) is mapped to `auth` by the client. */
export async function refreshYouTubeToken(credentials: Credentials): Promise<TokenSet> {
  if (!credentials.refreshToken) {
    throw new SocialApiError({
      category: "auth",
      platform: "youtube",
      code: "no_refresh_token",
      message: "This YouTube connection has no refresh token. Reconnect the account.",
    });
  }
  const { token, now } = await requestToken({
    grant_type: "refresh_token",
    refresh_token: credentials.refreshToken.reveal(),
  });
  const scopes = splitScopes(token.scope);
  return {
    accessToken: new Secret(token.access_token),
    // Google does not rotate: null keeps the stored refresh token.
    refreshToken: token.refresh_token ? new Secret(token.refresh_token) : null,
    tokenType: "bearer",
    accessTokenExpiresAt: new Date(now.getTime() + token.expires_in * 1000),
    refreshTokenExpiresAt: null,
    scopes: scopes.length > 0 ? scopes : credentials.scopes,
    obtainedAt: now,
  };
}

/** Removes the grant for this Google account (all of the app's tokens for it). */
export async function revokeYouTubeToken(credentials: Credentials): Promise<void> {
  const token = credentials.refreshToken ?? credentials.accessToken;
  await googleRaw({
    method: "POST",
    url: GOOGLE_REVOKE_URL,
    pathTemplate: "/revoke",
    body: { type: "form", value: { token: token.reveal() } },
  });
}

/** The channels of the signed-in Google account. Empty when the account has no channel. */
export async function listYouTubeChannels(tokens: TokenSet): Promise<ConnectableAccount[]> {
  const list = await googleCall(
    {
      method: "GET",
      url: `${YOUTUBE_API_BASE}/channels`,
      pathTemplate: "/youtube/v3/channels",
      query: { part: "snippet", mine: true, maxResults: 50 },
      accessToken: tokens.accessToken,
    },
    youtubeChannelListSchema,
  );
  return (list.items ?? []).map(mapYouTubeChannel);
}
