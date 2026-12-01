import { FileText, Film, ImageOff } from "lucide-react";

import { cn } from "@/lib/utils/cn";

import type { MediaKind } from "../types";

export type MediaThumbProps = {
  kind: MediaKind;
  previewUrl: string | null;
  /** Alt text of the asset. Empty when none was written: the file name next to it names the file. */
  alt: string;
  className?: string;
};

/**
 * Square preview of an asset. Images and GIFs show the file; videos and documents show an
 * icon (no video is loaded just to draw a tile).
 */
export function MediaThumb({ kind, previewUrl, alt, className }: MediaThumbProps) {
  const frame = cn(
    "flex aspect-square w-full items-center justify-center overflow-hidden rounded-control border border-border bg-surface-2 text-muted",
    className,
  );

  if ((kind === "image" || kind === "gif") && previewUrl) {
    return (
      <span className={frame}>
        {/* A short-lived signed URL of a private file: it must not go through the shared image optimiser cache. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={previewUrl} alt={alt} loading="lazy" decoding="async" className="size-full object-cover" />
      </span>
    );
  }

  const Icon = kind === "video" ? Film : kind === "document" ? FileText : ImageOff;
  return (
    <span className={frame}>
      <Icon aria-hidden="true" className="size-8" />
      {kind === "image" || kind === "gif" ? <span className="sr-only">Preview not available</span> : null}
    </span>
  );
}
