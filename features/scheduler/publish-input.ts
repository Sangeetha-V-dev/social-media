import "server-only";

import type { MediaKind, PublishInput, PublishMedia } from "@/lib/social/types";
import type { ErrorCategory } from "@/lib/utils/retry";

/**
 * Builds what an adapter publishes (`PublishInput`) from the stored rows of one variant.
 *
 * - Text: the variant's own text, or the shared text of the post when it has none.
 * - Media: the files attached to every variant first, then the files of this variant, each
 *   group in its stored order. Every file gets a FRESH signed URL: a URL from an earlier
 *   attempt may have expired, and URLs are never stored or logged.
 * - Idempotency key: `scheduled_posts.idempotency_key`. It is the same for every attempt and
 *   every step of one job, and a manual retry (a new job) gets a new one.
 *
 * No database access here: the worker passes the rows and the signing function in.
 */

/** How long a signed media URL stays valid. Platforms that fetch the file themselves may take minutes. */
export const PUBLISH_MEDIA_URL_TTL_SECONDS = 2 * 60 * 60;

export type PublishVariantRow = {
  id: string;
  /** Null = use the shared text. */
  content: string | null;
  platformOptions: unknown;
};

export type PublishPostRow = {
  content: string;
  linkUrl: string | null;
};

export type PublishAssetRow = {
  bucket: string;
  storagePath: string;
  mimeType: string;
  kind: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  altText: string | null;
  status: string;
  deletedAt: string | null;
};

export type PublishMediaRow = {
  /** Null = attached to every variant. */
  postVariantId: string | null;
  position: number;
  /** Alt text for this use; falls back to the asset's own. */
  altText: string | null;
  /** Null when the asset row is gone. */
  asset: PublishAssetRow | null;
};

/** Returns a URL the platform can fetch, or null when the file could not be signed. */
export type SignMediaUrl = (bucket: string, storagePath: string, expiresInSeconds: number) => Promise<string | null>;

export type PublishInputErrorCode = "media_missing" | "media_not_ready" | "media_url_unavailable";

/** A post that cannot be handed to an adapter. `category` decides whether the job is retried. */
export class PublishInputError extends Error {
  readonly code: PublishInputErrorCode;
  readonly category: Extract<ErrorCategory, "validation" | "media">;

  constructor(code: PublishInputErrorCode, category: "validation" | "media", message: string) {
    super(message);
    this.name = "PublishInputError";
    this.code = code;
    this.category = category;
  }
}

const MEDIA_KINDS: readonly MediaKind[] = ["image", "video", "gif", "document"];

function isMediaKind(value: string): value is MediaKind {
  return (MEDIA_KINDS as readonly string[]).includes(value);
}

function asOptions(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** The media rows of one variant, in publishing order. */
export function selectVariantMedia(media: readonly PublishMediaRow[], variantId: string): PublishMediaRow[] {
  const byPosition = (a: PublishMediaRow, b: PublishMediaRow) => a.position - b.position;
  return [
    ...media.filter((item) => item.postVariantId === null).sort(byPosition),
    ...media.filter((item) => item.postVariantId === variantId).sort(byPosition),
  ];
}

export type BuildPublishInputArgs = {
  variant: PublishVariantRow;
  post: PublishPostRow;
  /** Every `post_media` row of the post; the rows of other variants are ignored. */
  media: readonly PublishMediaRow[];
  /** `scheduled_posts.idempotency_key`. */
  idempotencyKey: string;
  signUrl: SignMediaUrl;
};

/**
 * @throws PublishInputError `validation` when an attached file no longer exists or never
 *   finished uploading (retrying cannot help); `media` when a URL could not be signed
 *   (storage hiccup: retried).
 */
export async function buildPublishInput(args: BuildPublishInputArgs): Promise<PublishInput> {
  const media: PublishMedia[] = [];

  for (const item of selectVariantMedia(args.media, args.variant.id)) {
    const asset = item.asset;
    if (!asset || asset.deletedAt !== null) {
      throw new PublishInputError(
        "media_missing",
        "validation",
        "A file attached to this post was deleted from the media library. Remove it from the post or attach it again.",
      );
    }
    if (asset.status !== "ready") {
      throw new PublishInputError(
        "media_not_ready",
        "validation",
        "A file attached to this post did not finish uploading. Upload it again.",
      );
    }
    const url = await args.signUrl(asset.bucket, asset.storagePath, PUBLISH_MEDIA_URL_TTL_SECONDS);
    if (!url) {
      throw new PublishInputError(
        "media_url_unavailable",
        "media",
        "An attached file could not be prepared for the platform. It will be tried again.",
      );
    }
    media.push({
      kind: isMediaKind(asset.kind) ? asset.kind : "document",
      url,
      mimeType: asset.mimeType,
      sizeBytes: asset.sizeBytes,
      width: asset.width,
      height: asset.height,
      durationMs: asset.durationMs,
      altText: item.altText ?? asset.altText,
    });
  }

  return {
    text: args.variant.content ?? args.post.content,
    linkUrl: args.post.linkUrl,
    media,
    options: asOptions(args.variant.platformOptions),
    idempotencyKey: args.idempotencyKey,
  };
}

/** What `publishing_attempts.request_summary` keeps about the input: sizes and counts, no text, no URLs. */
export function summarizePublishInput(input: PublishInput): Record<string, string | number | boolean | string[]> {
  return {
    text_length: [...input.text].length,
    has_link: input.linkUrl !== null,
    media_count: input.media.length,
    media_kinds: input.media.map((item) => item.kind),
    option_keys: Object.keys(input.options).sort(),
  };
}
