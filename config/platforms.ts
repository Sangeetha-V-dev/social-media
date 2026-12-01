/**
 * Social platform registry. Pure data, safe to import from client components.
 *
 * Tiers follow docs/DEVELOPMENT_ROADMAP.md: tier 1 ships at launch, tier 2 and 3
 * come after it. LinkedIn Company Pages are tier 2 but share the `linkedin` id.
 */

export const PLATFORM_IDS = [
  "facebook",
  "instagram",
  "linkedin",
  "youtube",
  "threads",
  "x",
  "pinterest",
  "telegram",
  "whatsapp",
  "reddit",
] as const;

export type PlatformId = (typeof PLATFORM_IDS)[number];

export type PlatformTier = 1 | 2 | 3;

export type PlatformDefinition = {
  readonly id: PlatformId;
  readonly displayName: string;
  readonly tier: PlatformTier;
};

export const PLATFORMS: Readonly<Record<PlatformId, PlatformDefinition>> = {
  facebook: { id: "facebook", displayName: "Facebook", tier: 1 },
  instagram: { id: "instagram", displayName: "Instagram", tier: 1 },
  linkedin: { id: "linkedin", displayName: "LinkedIn", tier: 1 },
  youtube: { id: "youtube", displayName: "YouTube", tier: 1 },
  threads: { id: "threads", displayName: "Threads", tier: 2 },
  x: { id: "x", displayName: "X", tier: 2 },
  pinterest: { id: "pinterest", displayName: "Pinterest", tier: 2 },
  telegram: { id: "telegram", displayName: "Telegram", tier: 2 },
  whatsapp: { id: "whatsapp", displayName: "WhatsApp", tier: 3 },
  reddit: { id: "reddit", displayName: "Reddit", tier: 3 },
};

export function isPlatformId(value: unknown): value is PlatformId {
  return typeof value === "string" && (PLATFORM_IDS as readonly string[]).includes(value);
}

export function getPlatform(id: PlatformId): PlatformDefinition {
  return PLATFORMS[id];
}

export type ParsedEnabledPlatforms = {
  /** Valid ids in registry order, without duplicates. */
  readonly platforms: PlatformId[];
  /** Entries that are not a known platform id. */
  readonly unknown: string[];
};

/** Parses the comma-separated `ENABLED_PLATFORMS` value. Empty or missing means none. */
export function parseEnabledPlatforms(raw: string | undefined | null): ParsedEnabledPlatforms {
  const entries = (raw ?? "")
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0);
  const unknown = [...new Set(entries.filter((entry) => !isPlatformId(entry)))];
  const platforms = PLATFORM_IDS.filter((id) => entries.includes(id));
  return { platforms, unknown };
}

/**
 * True when `platform` is in the enabled list for this environment.
 *
 * The list comes from `ENABLED_PLATFORMS`. This module stays client-safe, so the
 * caller passes it in: on the server use `env.ENABLED_PLATFORMS` from `config/env.ts`
 * and hand the result (or the list) to client components as a prop.
 */
export function isPlatformEnabled(
  platform: PlatformId,
  enabledPlatforms: readonly PlatformId[],
): boolean {
  return enabledPlatforms.includes(platform);
}

/** Enabled platform definitions in registry order. */
export function listEnabledPlatforms(
  enabledPlatforms: readonly PlatformId[],
): PlatformDefinition[] {
  return PLATFORM_IDS.filter((id) => enabledPlatforms.includes(id)).map((id) => PLATFORMS[id]);
}
