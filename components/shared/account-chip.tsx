import { Avatar } from "@/components/ui/avatar";
import { cn } from "@/lib/utils/cn";

import { PlatformIcon, type PlatformId } from "./platform-icon";

export type AccountChipProps = {
  platform: PlatformId;
  /** Handle or page name as the platform returned it. Rendered as plain text. */
  handle: string;
  /** Display name for the avatar initials. Defaults to the handle. */
  name?: string;
  avatarUrl?: string | null;
  className?: string;
};

/** Avatar + platform icon + handle. Long handles truncate; the full handle is in the title. */
export function AccountChip({ platform, handle, name, avatarUrl, className }: AccountChipProps) {
  return (
    <span
      className={cn(
        "inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-full border border-border bg-surface py-0.5 pr-3 pl-0.5 text-sm text-text",
        className,
      )}
    >
      <Avatar name={name ?? handle.replace(/^@/, "")} src={avatarUrl} size="sm" aria-hidden="true" />
      <PlatformIcon platform={platform} size="sm" />
      <span className="min-w-0 truncate" title={handle}>
        {handle}
      </span>
    </span>
  );
}
