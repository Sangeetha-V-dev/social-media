import "server-only";

import type { z } from "zod";

import { requireEnv } from "@/config/env";

import { metaGraphVersion } from "../meta-shared/graph";
import { Secret, type ConnectableAccount, type TokenSet } from "../types";

import { facebookCall } from "./client";
import { FACEBOOK_DIALOG_HOST, FACEBOOK_SCOPES } from "./constants";
import {
  facebookAccountsSchema,
  facebookPermissionsSchema,
  facebookTokenSchema,
  mapFacebookPage,
} from "./mappers";

/**
 * Facebook Login (manual flow) for Pages.
 * https://developers.facebook.com/docs/facebook-login/guides/advanced/manual-flow (checked 2026-11-29)
 *
 * - No PKCE: it is not documented for the server-side flow (only on the OIDC page, marked
 *   "in testing"). Protection is `state` plus the app secret.
 * - No refresh token. The short-lived user token is exchanged for a long-lived one (~60 days),
 *   and Page tokens obtained with it have no expiry date. When a Page token stops working
 *   the person reconnects.
 * - No `revoke`: `DELETE /{user-id}/permissions` needs the USER token (only the Page token is
 *   stored) and would remove the app for every Page of that person, in every workspace.
 */

const MAX_ACCOUNT_PAGES = 10;

export function getFacebookAuthorizationUrl(input: { state: string; redirectUri: string }): string {
  const url = new URL(`${FACEBOOK_DIALOG_HOST}/${metaGraphVersion()}/dialog/oauth`);
  url.searchParams.set("client_id", requireEnv("META_APP_ID"));
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("state", input.state);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", FACEBOOK_SCOPES.join(","));
  return url.toString();
}

/** Code → short-lived user token → long-lived user token, plus the permissions really granted. */
export async function exchangeFacebookCode(input: { code: string; redirectUri: string }): Promise<TokenSet> {
  const now = new Date();
  const shortLived = await facebookCall(
    {
      method: "GET",
      path: "/oauth/access_token",
      pathTemplate: "/oauth/access_token",
      query: {
        client_id: requireEnv("META_APP_ID"),
        client_secret: requireEnv("META_APP_SECRET"),
        redirect_uri: input.redirectUri,
        code: input.code,
      },
    },
    facebookTokenSchema,
  );

  const longLived = await facebookCall(
    {
      method: "GET",
      path: "/oauth/access_token",
      pathTemplate: "/oauth/access_token",
      query: {
        grant_type: "fb_exchange_token",
        client_id: requireEnv("META_APP_ID"),
        client_secret: requireEnv("META_APP_SECRET"),
        fb_exchange_token: shortLived.access_token,
      },
    },
    facebookTokenSchema,
  );
  const accessToken = new Secret(longLived.access_token);

  const permissions = await facebookCall(
    { method: "GET", path: "/me/permissions", pathTemplate: "/me/permissions", accessToken },
    facebookPermissionsSchema,
  );

  return {
    accessToken,
    refreshToken: null,
    tokenType: longLived.token_type ?? "bearer",
    accessTokenExpiresAt:
      longLived.expires_in === undefined ? null : new Date(now.getTime() + longLived.expires_in * 1000),
    refreshTokenExpiresAt: null,
    scopes: permissions.data.filter((entry) => entry.status === "granted").map((entry) => entry.permission),
    obtainedAt: now,
  };
}

/** The Pages the person manages, each with its own Page token. */
export async function listFacebookPages(tokens: TokenSet): Promise<ConnectableAccount[]> {
  const accounts: ConnectableAccount[] = [];
  let after: string | null = null;
  for (let page = 0; page < MAX_ACCOUNT_PAGES; page += 1) {
    const result: z.infer<typeof facebookAccountsSchema> = await facebookCall(
      {
        method: "GET",
        path: "/me/accounts",
        pathTemplate: "/me/accounts",
        accessToken: tokens.accessToken,
        query: { fields: "id,name,access_token,category,tasks,link,picture{url}", limit: 100, after },
      },
      facebookAccountsSchema,
    );
    accounts.push(...result.data.map((item) => mapFacebookPage(item, tokens)));
    after = result.paging?.next && result.paging.cursors?.after ? result.paging.cursors.after : null;
    if (after === null) break;
  }
  return accounts;
}
