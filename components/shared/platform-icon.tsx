import { PLATFORM_IDS, type PlatformId } from "@/config/platforms";
import { cn } from "@/lib/utils/cn";

export { PLATFORM_IDS, type PlatformId };

// lucide-react ships no brand logos and the token file has no brand colours yet,
// so each platform is shown as a short text mark on a neutral chip.
const PLATFORMS: Record<PlatformId, { name: string; mark: string }> = {
  instagram: { name: "Instagram", mark: "IG" },
  facebook: { name: "Facebook", mark: "FB" },
  linkedin: { name: "LinkedIn", mark: "in" },
  youtube: { name: "YouTube", mark: "YT" },
  x: { name: "X", mark: "X" },
  threads: { name: "Threads", mark: "TH" },
  pinterest: { name: "Pinterest", mark: "PI" },
  whatsapp: { name: "WhatsApp", mark: "WA" },
  telegram: { name: "Telegram", mark: "TG" },
  reddit: { name: "Reddit", mark: "RD" },
};

/** Display name of a platform, for labels and messages. */
export function platformName(platform: PlatformId): string {
  return PLATFORMS[platform].name;
}

export type PlatformIconSize = "sm" | "md" | "lg";

const SIZES: Record<PlatformIconSize, string> = {
  sm: "size-5",
  md: "size-6",
  lg: "size-8 text-sm",
};

export type PlatformIconProps = {
  platform: PlatformId;
  size?: PlatformIconSize;
  /** Set when the platform name is already written next to the icon. */
  decorative?: boolean;
  className?: string;
};

export function PlatformIcon({
  platform,
  size = "md",
  decorative = false,
  className,
}: PlatformIconProps) {
  const { name, mark } = PLATFORMS[platform];

  return (
    <span
      role={decorative ? undefined : "img"}
      aria-label={decorative ? undefined : name}
      aria-hidden={decorative || undefined}
      title={decorative ? undefined : name}
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-control border border-border bg-surface-2 font-mono text-xs leading-none font-semibold tracking-tighter text-muted select-none",
        SIZES[size],
        className,
      )}
    >
      {mark}
    </span>
  );
}
