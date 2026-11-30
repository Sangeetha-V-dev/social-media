import "server-only";

import { env } from "@/config/env";
import { isPlatformEnabled, type PlatformId } from "@/config/platforms";

import { SocialApiError } from "./errors";
import { facebookAdapter } from "./facebook";
import { instagramAdapter } from "./instagram";
import { linkedinAdapter } from "./linkedin";
import type { SocialAdapter } from "./types";
import { youtubeAdapter } from "./youtube";

/**
 * The only way the rest of the app reaches an adapter (docs/PROJECT_ARCHITECTURE.md section 7).
 * A platform is available when it has an adapter AND is listed in `ENABLED_PLATFORMS`.
 */

const ADAPTERS: Readonly<Partial<Record<PlatformId, SocialAdapter>>> = {
  facebook: facebookAdapter,
  instagram: instagramAdapter,
  linkedin: linkedinAdapter,
  youtube: youtubeAdapter,
};

/** True when an adapter has been built for the platform, whatever the feature flag says. */
export function hasAdapter(platform: PlatformId): boolean {
  return ADAPTERS[platform] !== undefined;
}

/** True when the platform has an adapter and is enabled in this environment. */
export function isPlatformAvailable(platform: PlatformId): boolean {
  return hasAdapter(platform) && isPlatformEnabled(platform, env.ENABLED_PLATFORMS);
}

/**
 * Returns the adapter of a platform.
 * Throws `SocialApiError` (`validation`): `platform_not_supported` when no adapter exists,
 * `platform_disabled` when the feature flag is off.
 *
 * `includeDisabled` skips the feature flag. Use it only to clean up: disconnecting an account
 * or answering a webhook of a platform that was switched off.
 */
export function getAdapter(platform: PlatformId, options: { includeDisabled?: boolean } = {}): SocialAdapter {
  const adapter = ADAPTERS[platform];
  if (!adapter) {
    throw new SocialApiError({
      category: "validation",
      platform,
      code: "platform_not_supported",
      message: `${platform} is not supported yet.`,
    });
  }
  if (!options.includeDisabled && !isPlatformEnabled(platform, env.ENABLED_PLATFORMS)) {
    throw new SocialApiError({
      category: "validation",
      platform,
      code: "platform_disabled",
      message: `${platform} is not enabled in this environment.`,
    });
  }
  return adapter;
}

/** Adapters that can be used in this environment, in registry order. */
export function listAvailableAdapters(): SocialAdapter[] {
  return (Object.keys(ADAPTERS) as PlatformId[]).filter(isPlatformAvailable).map((platform) => ADAPTERS[platform]!);
}

/**
 * Whether the connect flow of a platform uses PKCE. None of the four first platforms
 * documents PKCE for a server-side web app with a client secret (checked 2026-11-29), so
 * `createOAuthState({ usePkce })` gets `false` for all of them today.
 */
export const PLATFORM_USES_PKCE: Readonly<Partial<Record<PlatformId, boolean>>> = {
  facebook: false,
  instagram: false,
  linkedin: false,
  youtube: false,
};
