"use client";

import { useState, type ComponentProps } from "react";

import { cn } from "@/lib/utils/cn";

export type AvatarSize = "sm" | "md" | "lg";

const SIZES: Record<AvatarSize, string> = {
  sm: "size-6 text-xs",
  md: "size-8 text-xs",
  lg: "size-10 text-sm",
};

function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters = words.slice(0, 2).map((word) => Array.from(word)[0] ?? "");
  return letters.join("").toUpperCase() || "?";
}

export type AvatarProps = Omit<ComponentProps<"span">, "children"> & {
  /** Person or account name. Used as the accessible name and for the initials. */
  name: string;
  src?: string | null;
  size?: AvatarSize;
};

/** Round picture with an initials fallback when there is no image or it fails to load. */
export function Avatar({ name, src, size = "md", className, ...props }: AvatarProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const showImage = Boolean(src) && failedSrc !== src;

  return (
    <span
      role="img"
      aria-label={name}
      className={cn(
        "relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full border border-border bg-surface-2 font-medium text-muted select-none",
        SIZES[size],
        className,
      )}
      {...props}
    >
      <span aria-hidden="true">{initialsOf(name)}</span>
      {showImage && src ? (
        // Avatars come from many platform CDNs that are not in images.remotePatterns, so next/image cannot serve them.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={src}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailedSrc(src)}
          className="absolute inset-0 size-full object-cover"
        />
      ) : null}
    </span>
  );
}
