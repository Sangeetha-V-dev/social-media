import "server-only";

import { env, type ServerEnvName } from "@/config/env";
import type { PlatformId } from "@/config/platforms";

/**
 * Small server-side facts about the connect flow, shared by the Server Actions and the
 * callback Route Handler.
 */

/**
 * The redirect URI registered at the platform. It must be byte-identical when the
 * authorisation URL is built and when the code is exchanged.
 */
export function socialCallbackUrl(platform: PlatformId): string {
  return `${env.NEXT_PUBLIC_APP_URL}/api/social/${platform}/callback`;
}

/** App credentials a platform's OAuth flow cannot work without. */
const REQUIRED_ENV: Partial<Record<PlatformId, readonly ServerEnvName[]>> = {
  facebook: ["META_APP_ID", "META_APP_SECRET"],
  instagram: ["INSTAGRAM_APP_ID", "INSTAGRAM_APP_SECRET"],
  linkedin: ["LINKEDIN_CLIENT_ID", "LINKEDIN_CLIENT_SECRET"],
  youtube: ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"],
};

/** True when the platform's app id and secret are set in this environment. Names only, never values. */
export function isPlatformConfigured(platform: PlatformId): boolean {
  const names = REQUIRED_ENV[platform];
  if (!names) return false;
  return names.every((name) => env[name] !== undefined);
}
