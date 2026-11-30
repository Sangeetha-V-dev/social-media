import "server-only";

import { requireEnv } from "@/config/env";

import { socialFetch } from "../http";
import { metaErrorFromResponse } from "../meta-shared/graph";
import { parseResponse } from "../parse";
import { Secret, type ConnectableAccount, type Credentials, type TokenSet } from "../types";

import { instagramCall } from "./client";
import { INSTAGRAM_AUTHORIZE_URL, INSTAGRAM_SCOPES, INSTAGRAM_TOKEN_URL } from "./constants";
import {
  instagramLongLivedTokenSchema,
  instagramProfileSchema,
  instagramShortLivedTokenSchema,
  mapInstagramProfile,
} from "./mappers";

/**
 * Business Login for Instagram (checked 2026-11-29):
 * https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/business-login
 *
 * code → short-lived token (api.instagram.com) → long-lived token (60 days) → refreshed with
 * the token itself once it is at least 24 hours old. No refresh token, no PKCE (not documented),
 * and no documented revoke endpoint for Instagram Login, so there is no `revoke`.
 */

export function getInstagramAuthorizationUrl(input: { state: string; redirectUri: string }): string {
  const url = new URL(INSTAGRAM_AUTHORIZE_URL);
  url.searchParams.set("client_id", requireEnv("INSTAGRAM_APP_ID"));
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", INSTAGRAM_SCOPES.join(","));
  url.searchParams.set("state", input.state);
  return url.toString();
}

function toTokenSet(
  token: { access_token: string; token_type?: string; expires_in: number },
  scopes: string[],
  now: Date,
): TokenSet {
  return {
    accessToken: new Secret(token.access_token),
    refreshToken: null,
    tokenType: token.token_type ?? "bearer",
    accessTokenExpiresAt: new Date(now.getTime() + token.expires_in * 1000),
    refreshTokenExpiresAt: null,
    scopes,
    obtainedAt: now,
  };
}

export async function exchangeInstagramCode(input: { code: string; redirectUri: string }): Promise<TokenSet> {
  const now = new Date();
  const pathTemplate = "/oauth/access_token";
  const response = await socialFetch({
    platform: "instagram",
    method: "POST",
    url: INSTAGRAM_TOKEN_URL,
    pathTemplate,
    body: {
      type: "form",
      value: {
        client_id: requireEnv("INSTAGRAM_APP_ID"),
        client_secret: requireEnv("INSTAGRAM_APP_SECRET"),
        grant_type: "authorization_code",
        redirect_uri: input.redirectUri,
        // "The `#_` appended to the end of the redirect URI is not part of the code itself".
        code: input.code.replace(/#_$/, ""),
      },
    },
  });
  if (!response.ok) throw metaErrorFromResponse("instagram", response, { pathTemplate });
  const shortLived = parseResponse(instagramShortLivedTokenSchema, response.json, {
    platform: "instagram",
    endpoint: pathTemplate,
  });

  const longLived = await instagramCall(
    {
      method: "GET",
      path: "/access_token",
      pathTemplate: "/access_token",
      versioned: false,
      query: {
        grant_type: "ig_exchange_token",
        client_secret: requireEnv("INSTAGRAM_APP_SECRET"),
        access_token: shortLived.access_token,
      },
    },
    instagramLongLivedTokenSchema,
  );
  return toTokenSet(longLived, shortLived.permissions, now);
}

/** Exchanges the current long-lived token for a new 60-day one. The old scopes are kept. */
export async function refreshInstagramToken(credentials: Credentials): Promise<TokenSet> {
  const now = new Date();
  const refreshed = await instagramCall(
    {
      method: "GET",
      path: "/refresh_access_token",
      pathTemplate: "/refresh_access_token",
      versioned: false,
      query: { grant_type: "ig_refresh_token", access_token: credentials.accessToken.reveal() },
    },
    instagramLongLivedTokenSchema,
  );
  return toTokenSet(refreshed, credentials.scopes, now);
}

/** Instagram Login connects exactly one professional account. */
export async function listInstagramAccounts(tokens: TokenSet): Promise<ConnectableAccount[]> {
  const profile = await instagramCall(
    {
      method: "GET",
      path: "/me",
      pathTemplate: "/me",
      accessToken: tokens.accessToken,
      query: { fields: "id,user_id,username,name,account_type,profile_picture_url" },
    },
    instagramProfileSchema,
  );
  return [mapInstagramProfile(profile)];
}
