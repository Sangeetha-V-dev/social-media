import { Link2 } from "lucide-react";

import { AccountChip } from "@/components/shared/account-chip";
import { platformName } from "@/components/shared/platform-icon";
import { MediaThumb } from "@/features/media/components/media-thumb";
import type { MediaKind } from "@/features/media/types";

import type { PublishTargetDto } from "../types";

export type PreviewMedia = {
  id: string;
  kind: MediaKind;
  previewUrl: string | null;
  altText: string;
  fileName: string;
};

export type PostPreviewProps = {
  target: PublishTargetDto;
  /** The text this account will publish. */
  text: string;
  linkUrl: string;
  media: readonly PreviewMedia[];
  options: Readonly<Record<string, unknown>>;
};

const MAX_TILES = 4;

function codePoints(text: string): number {
  return [...text].length;
}

/**
 * How the post will roughly read on one account. It shows the real text, files and options;
 * it does not imitate the platform's own design, and says so.
 */
export function PostPreview({ target, text, linkUrl, media, options }: PostPreviewProps) {
  const length = codePoints(text);
  const over = target.maxTextLength !== null && length > target.maxTextLength;
  const title = typeof options.title === "string" ? options.title : "";
  const articleTitle = typeof options.articleTitle === "string" ? options.articleTitle : "";
  const shown = media.slice(0, MAX_TILES);
  const hidden = media.length - shown.length;

  return (
    <article
      aria-label={`Preview for ${platformName(target.platform)}, ${target.displayName}`}
      className="flex flex-col gap-3 rounded-card border border-border bg-surface p-4"
    >
      <div className="flex items-center justify-between gap-2">
        <AccountChip
          platform={target.platform}
          handle={target.username ? `@${target.username.replace(/^@/, "")}` : target.displayName}
          name={target.displayName}
          avatarUrl={target.avatarUrl}
        />
        {target.maxTextLength !== null ? (
          <span className={`shrink-0 text-xs tabular-nums ${over ? "font-medium text-danger" : "text-muted"}`}>
            {length.toLocaleString("en-US")} / {target.maxTextLength.toLocaleString("en-US")}
            {over ? <span className="sr-only"> characters, over the limit</span> : null}
          </span>
        ) : null}
      </div>

      {target.platform === "youtube" ? (
        <p className="text-sm font-semibold wrap-anywhere text-text">{title || "Untitled video"}</p>
      ) : null}

      {text.trim().length > 0 ? (
        <p className="text-sm wrap-anywhere whitespace-pre-wrap text-text">{text}</p>
      ) : (
        <p className="text-sm text-subtle">No text yet</p>
      )}

      {shown.length > 0 ? (
        <ul aria-label="Attached media" className={`grid gap-1.5 ${shown.length === 1 ? "grid-cols-1" : "grid-cols-2"}`}>
          {shown.map((item, index) => (
            <li key={item.id} className="relative">
              <MediaThumb
                kind={item.kind}
                previewUrl={item.previewUrl}
                alt={item.altText || item.fileName}
                className={shown.length === 1 ? "aspect-video" : undefined}
              />
              {hidden > 0 && index === shown.length - 1 ? (
                <span className="absolute inset-0 flex items-center justify-center rounded-control bg-black/50 text-sm font-medium text-primary-fg">
                  +{hidden} more
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}

      {linkUrl.trim().length > 0 && target.supports.link ? (
        <p className="flex items-start gap-2 rounded-control border border-border bg-surface-2 px-3 py-2 text-xs text-muted">
          <Link2 aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          <span className="flex min-w-0 flex-col">
            {articleTitle ? <span className="font-medium wrap-anywhere text-text">{articleTitle}</span> : null}
            <span className="wrap-anywhere">{linkUrl}</span>
          </span>
        </p>
      ) : null}
    </article>
  );
}
