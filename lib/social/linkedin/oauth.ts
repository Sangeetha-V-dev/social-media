import "server-only";

import { requireEnv } from "@/config/env";

import { SocialApiError } from "../errors";
import { socialFetch } from "../http";
import { parseResponse } from "../parse";
import { Secret, type ConnectableAccount, type Credentials, type TokenSet } from "../types";

import { linkedinCall, linkedinErrorFromResponse } from "./client";
import { LINKEDIN_AUTHORIZE_URL, LINKEDIN_MEMBER_SCOPES, LINKEDIN_TOKEN_URL } from "./constants";
import { linkedinTokenSchema, linkedinUserInfoSchema, mapLinkedInMember, splitLinkedInScopes } from "./mappers";

/**
 * LinkedIn 3-legged OAuth (checked 2026-11-29):
 * https://learn.microsoft.com/en-us/linkedin/shared/authentication/authorization-code-flow
 *
 * - No PKCE on this flow. PKCE exists only on the native-client flow (a different authorize
 *   URL, loopback redirects, enabled by LinkedIn per app), which a web app cannot use.
 * - Access tokens last 60 days. Refresh tokens exist only for approved Marketing Developer
 *   Platform partners; without one the member reconnects. `refreshLinkedInToken` is used
 *   only when a refresh token was stored.
 * - No `revoke`: LinkedIn documents token introspection but no revoke endpoint.
 * - Requesting a different scope set invalidates the member's earlier tokens for this app.
 *
 * Company Pages are NOT connectable yet: listing them needs the Community Management API
 * (`rw_organization_admin`, a separate vetted app) and the organisation lookup endpoint was
 * not verified. Only the member's own profile is returned.
 */

export function getLinkedInAuthorizationUrl(input: { state: string; redirectUri: string }): string {
  const url = new URL(LINKEDIN_AUTHORIZE_URL);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", requireEnv("LINKEDIN_CLIENT_ID"));
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("state", input.state);
  url.searchParams.set("scope", LINKEDIN_MEMBER_SCOPES.join(" "));
  return url.toString();
}

async function requestToken(form: Record<string, string>, fallbackScopes: string[]): Promise<TokenSet> {
  const now = new Date();
  const pathTemplate = "/oauth/v2/accessToken";
  const response = await socialFetch({
    platform: "linkedin",
    method: "POST",
    url: LINKEDIN_TOKEN_URL,
    pathTemplate,
    body: {
      type: "form",
      value: {
        ...form,
        client_id: requireEnv("LINKEDIN_CLIENT_ID"),
        client_secret: requireEnv("LINKEDIN_CLIENT_SECRET"),
      },
    },
  });
  if (!response.ok) throw linkedinErrorFromResponse(response, { pathTemplate }, { oauth: true });
  const token = parseResponse(linkedinTokenSchema, response.json, { platform: "linkedin", endpoint: pathTemplate });
  const scopes = splitLinkedInScopes(token.scope);
  return {
    accessToken: new Secret(token.access_token),
    refreshToken: token.refresh_token ? new Secret(token.refresh_token) : null,
    tokenType: "bearer",
    accessTokenExpiresAt: new Date(now.getTime() + token.expires_in * 1000),
    refreshTokenExpiresAt:
      token.refresh_token_expires_in === undefined
        ? null
        : new Date(now.getTime() + token.refresh_token_expires_in * 1000),
    scopes: scopes.length > 0 ? scopes : fallbackScopes,
    obtainedAt: now,
  };
}

export function exchangeLinkedInCode(input: { code: string; redirectUri: string }): Promise<TokenSet> {
  return requestToken({ grant_type: "authorization_code", code: input.code, redirect_uri: input.redirectUri }, []);
}

/** Partners only. The refresh token keeps its original 365-day lifetime. */
export async function refreshLinkedInToken(credentials: Credentials): Promise<TokenSet> {
  if (!credentials.refreshToken) {
    throw new SocialApiError({
      category: "auth",
      platform: "linkedin",
      code: "no_refresh_token",
      message: "LinkedIn gave this app no refresh token. Reconnect the account.",
    });
  }
  return requestToken({ grant_type: "refresh_token", refresh_token: credentials.refreshToken.reveal() }, credentials.scopes);
}

export async function listLinkedInAccounts(tokens: TokenSet): Promise<ConnectableAccount[]> {
  const user = await linkedinCall(
    { method: "GET", path: "/v2/userinfo", pathTemplate: "/v2/userinfo", accessToken: tokens.accessToken },
    linkedinUserInfoSchema,
  );
  return [mapLinkedInMember(user)];
}
