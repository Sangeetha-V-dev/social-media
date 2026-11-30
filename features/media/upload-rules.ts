import type { MediaKind } from "./types";

/**
 * Rules for what may be uploaded. Pure and client-safe: the dropzone uses them to refuse a
 * file before any request, and the Server Actions apply the same rules again.
 *
 * The list and the size limit mirror the `media` bucket
 * (supabase/migrations/20261129100800_media.sql). Storage enforces them a third time.
 */

export const MEDIA_BUCKET = "media";

export const MIME_KINDS: Readonly<Record<string, MediaKind>> = {
  "image/jpeg": "image",
  "image/png": "image",
  "image/webp": "image",
  "image/gif": "gif",
  "video/mp4": "video",
  "video/quicktime": "video",
  "video/webm": "video",
  "application/pdf": "document",
};

export const ALLOWED_MIME_TYPES: readonly string[] = Object.keys(MIME_KINDS);

/** For the `accept` attribute of the file input. */
export const ACCEPT_ATTRIBUTE = ALLOWED_MIME_TYPES.join(",");

export const MAX_FILE_BYTES = 500 * 1024 * 1024;

/**
 * Files above this size use the resumable (TUS) protocol; smaller ones a signed upload URL.
 * It is also the chunk size: Supabase Storage requires chunks of exactly 6 MB (the last one
 * may be smaller).
 */
export const RESUMABLE_THRESHOLD_BYTES = 6 * 1024 * 1024;

export const MAX_FILE_NAME_LENGTH = 120;
export const MAX_ALT_TEXT_LENGTH = 1000;
export const MAX_TAGS = 20;
export const MAX_TAG_LENGTH = 40;
export const MAX_FOLDER_LENGTH = 120;

/** Lifetime of the signed preview URLs handed to the browser. */
export const PREVIEW_URL_TTL_SECONDS = 15 * 60;

export const ALLOWED_TYPES_LABEL = "JPEG, PNG, WebP and GIF images, MP4, MOV and WebM videos, and PDF files";

export function kindForMimeType(mimeType: string): MediaKind | null {
  return MIME_KINDS[mimeType.trim().toLowerCase()] ?? null;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  const units = ["B", "KB", "MB", "GB"] as const;
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = unit === 0 || value >= 100 ? 0 : 1;
  return `${value.toFixed(digits)} ${units[unit] ?? "B"}`;
}

export type UploadCheck =
  | { ok: true; kind: MediaKind }
  | { ok: false; reason: "type" | "empty" | "too_large"; message: string };

/** Type and size check for one file. The same answer in the browser and on the server. */
export function checkUploadCandidate(file: { mimeType: string; sizeBytes: number }): UploadCheck {
  const kind = kindForMimeType(file.mimeType);
  if (!kind) {
    return {
      ok: false,
      reason: "type",
      message: `This file type cannot be uploaded. Use ${ALLOWED_TYPES_LABEL}.`,
    };
  }
  if (!Number.isFinite(file.sizeBytes) || file.sizeBytes <= 0) {
    return { ok: false, reason: "empty", message: "This file is empty." };
  }
  if (file.sizeBytes > MAX_FILE_BYTES) {
    return {
      ok: false,
      reason: "too_large",
      message: `This file is larger than ${formatBytes(MAX_FILE_BYTES)}, the most one file can be.`,
    };
  }
  return { ok: true, kind };
}

export function uploadMethodFor(sizeBytes: number): "signed" | "resumable" {
  return sizeBytes > RESUMABLE_THRESHOLD_BYTES ? "resumable" : "signed";
}

/**
 * A file name that is safe as the last segment of a Storage key: ASCII letters, digits, dot,
 * hyphen and underscore. Everything else becomes a hyphen. The original name stays in
 * `media_assets.file_name` for display.
 */
export function storageFileName(fileName: string): string {
  const base = fileName.normalize("NFKD").replace(/[^\x20-\x7E]/g, "");
  const cleaned = base
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "");
  return cleaned.slice(-MAX_FILE_NAME_LENGTH) || "file";
}

/** `<workspace_id>/<asset_id>/<file_name>`: the first segment is what the storage policies check. */
export function buildStoragePath(workspaceId: string, assetId: string, fileName: string): string {
  return `${workspaceId}/${assetId}/${storageFileName(fileName)}`;
}

/** `Campaigns//Spring ` -> `/Campaigns/Spring`. The root folder is `/`. */
export function normalizeFolder(folder: string): string {
  const segments = folder
    .split("/")
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0 && segment !== "." && segment !== "..");
  return `/${segments.join("/")}`;
}

/** Trimmed, lower-cased, without `#`, unique, in first-seen order. */
export function normalizeTags(tags: readonly string[]): string[] {
  const seen = new Set<string>();
  for (const tag of tags) {
    const cleaned = tag.trim().replace(/^#+/, "").toLowerCase();
    if (cleaned) seen.add(cleaned);
  }
  return [...seen];
}
