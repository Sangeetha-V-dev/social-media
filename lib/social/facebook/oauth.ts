import "server-only";

import type { z } from "zod";

import { requireEnv } from "@/config/env";
import { logger } from "@/lib/logger";

import { toSocialApiError } from "../errors";
import { metaGraphVersion, metaIdSchema } from "../meta-shared/graph";
import { Secret, type AdapterContext, type ConnectableAccount, type TokenSet } from "../types";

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

/**
 * The app-scoped id of the person who logged in (`GET /me?fields=id`, no extra permission).
 * It is the `user_id` Meta sends in a data-deletion request, and the only link between that
 * request and the Pages connected with this login: a Page row stores the Page id only.
 *
 * Best effort: a failure here does not stop the connection. The Page is then saved without
 * `metaUserId` and a later data-deletion request cannot be matched to it automatically.
 */
async function readFacebookLoginUserId(tokens: TokenSet): Promise<string | null> {
  try {
    const me = await facebookCall(
      { method: "GET", path: "/me", pathTemplate: "/me", accessToken: tokens.accessToken, query: { fields: "id" } },
      metaIdSchema,
    );
    return me.id;
  } catch (error) {
    logger.warn("facebook.login_user_id_unavailable", { error: toSocialApiError(error, "facebook").toJSON() });
    return null;
  }
}

/**
 * The Pages the person manages, each with its own Page token. Every Page carries the
 * login's app-scoped user id as `metadata.metaUserId` (see `readFacebookLoginUserId`).
 */
export async function listFacebookPages(tokens: TokenSet): Promise<ConnectableAccount[]> {
  const metaUserId = await readFacebookLoginUserId(tokens);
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
    accounts.push(...result.data.map((item) => mapFacebookPage(item, tokens, metaUserId)));
    after = result.paging?.next && result.paging.cursors?.after ? result.paging.cursors.after : null;
    if (after === null) break;
  }
  return accounts;
}

/**
 * Cheap check that a stored Page token still works: `GET /{page-id}?fields=id` with the Page
 * token. Needs no permission beyond the ones the connection already has. Page tokens have no
 * expiry date, so this is the only way to notice a revoked one before it is needed.
 * Throws `SocialApiError`; category `auth` means the Page must be reconnected.
 */
export async function checkFacebookPageToken(ctx: AdapterContext): Promise<void> {
  await facebookCall(
    {
      method: "GET",
      path: `/${ctx.externalAccountId}`,
      pathTemplate: "/{page-id}",
      accessToken: ctx.accessToken,
      query: { fields: "id" },
      now: ctx.now,
    },
    metaIdSchema,
  );
}
