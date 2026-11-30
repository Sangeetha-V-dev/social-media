import "server-only";

import { env } from "@/config/env";

import { MB } from "../validation";

/**
 * LinkedIn. Facts checked against learn.microsoft.com/en-us/linkedin on 2026-11-29.
 *
 * Two products are involved:
 * - Self-serve ("Share on LinkedIn" + "Sign In with LinkedIn using OpenID Connect"):
 *   posting to the member's own profile. This is what Tier 1 uses.
 * - Community Management API (vetted, separate app): Company Pages, comments, statistics,
 *   webhooks. The code for comments, statistics and webhooks is here, but connecting a
 *   Company Page is not built yet (see oauth.ts).
 */

export const LINKEDIN_AUTHORIZE_URL = "https://www.linkedin.com/oauth/v2/authorization";
export const LINKEDIN_TOKEN_URL = "https://www.linkedin.com/oauth/v2/accessToken";
export const LINKEDIN_API_HOST = "https://api.linkedin.com";
/** Hosts an image `uploadUrl` may point to. */
export const LINKEDIN_UPLOAD_HOSTS = ["linkedin.com", "licdn.com"] as const;

/**
 * `Linkedin-Version` header (YYYYMM). 202611 was the latest on 2026-11-29. Each version is
 * supported for at least one year; a missing version answers 400 `VERSION_MISSING` and a
 * sunset one 426 `NONEXISTENT_VERSION`.
 */
export const LINKEDIN_DEFAULT_API_VERSION = "202611";
/**
 * Estimated end of support for the default version: LinkedIn publishes exact dates on
 * https://learn.microsoft.com/en-us/linkedin/marketing/versioning (202601 ends 2027-01-15),
 * and none was listed for 202611 yet. A unit test fails 60 days before this date.
 */
export const LINKEDIN_DEFAULT_API_VERSION_SUNSET = "2027-11-15";

export function linkedinApiVersion(): string {
  return env.LINKEDIN_API_VERSION ?? LINKEDIN_DEFAULT_API_VERSION;
}

/**
 * Self-serve scopes. `openid profile` give the member id (`/v2/userinfo`), `w_member_social`
 * allows posting. `email` is not requested: the app does not need it.
 */
export const LINKEDIN_MEMBER_SCOPES = ["openid", "profile", "w_member_social"] as const;

export const LINKEDIN_LIMITS = {
  /**
   * UNVERIFIED: 3,000 characters is LinkedIn's well-known post limit, but neither the Posts
   * API page nor its schema states a number (only the error `FIELD_LENGTH_TOO_LONG`).
   */
  maxTextLength: 3_000,
  /** Multi-image posts: "Minimum of 2 images and maximum of 20 images". */
  maxImages: 20,
  /** "Images with less than 36,152,320 pixels"; JPG, GIF, PNG. */
  maxImagePixels: 36_152_320,
  imageMimeTypes: ["image/jpeg", "image/png", "image/gif"] as readonly string[],
  /**
   * App-side cap: LinkedIn states no byte limit, but each image is read into memory in a
   * serverless function before it is uploaded.
   */
  maxImageBytes: 20 * MB,
  /** Image alt text: at most 4,086 characters. */
  maxAltTextLength: 4_086,
  /** Share on LinkedIn: 150 requests per member per day (UTC), 100,000 per app. */
  memberRequestsPerDay: 150,
} as const;

/** `urn:li:person:…` (member profile) or `urn:li:organization:…` (Company Page). */
export function isLinkedInOrganization(externalAccountId: string): boolean {
  return externalAccountId.startsWith("urn:li:organization:");
}

/** URNs inside a path or a Rest.li query value must be URL-encoded. */
export function encodeUrn(urn: string): string {
  return encodeURIComponent(urn);
}

/** Documented for `urn:li:ugcPost`; used for `urn:li:share` too (UNVERIFIED for shares). */
export function linkedinPostUrl(urn: string): string {
  return `https://www.linkedin.com/feed/update/${urn}/`;
}
