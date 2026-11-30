import "server-only";

import type { PublishMedia, ValidationIssue } from "./types";

/** Small helpers shared by every adapter's `validatePost`. Pure. */

export function issue(
  code: string,
  field: string,
  message: string,
  extra: { limit?: number; severity?: "error" | "warning" } = {},
): ValidationIssue {
  return {
    code,
    field,
    message,
    severity: extra.severity ?? "error",
    ...(extra.limit === undefined ? {} : { limit: extra.limit }),
  };
}

/** Length in Unicode code points (an emoji counts once, not as two UTF-16 units). */
export function codePointLength(text: string): number {
  return [...text].length;
}

export function utf8ByteLength(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

export function countHashtags(text: string): number {
  return text.match(/(^|[^\p{L}\p{N}_&])#[\p{L}\p{N}_]+/gu)?.length ?? 0;
}

export function countMentions(text: string): number {
  return text.match(/(^|[^\p{L}\p{N}_.])@[A-Za-z0-9_.]+/gu)?.length ?? 0;
}

/** Width divided by height, or null when the dimensions are not known. */
export function aspectRatio(media: Pick<PublishMedia, "width" | "height">): number | null {
  if (!media.width || !media.height) return null;
  return media.width / media.height;
}

/** Tolerance for aspect-ratio limits, so 1080x1350 (0.8) passes a 4:5 limit despite rounding. */
export const ASPECT_TOLERANCE = 0.01;

export const MB = 1024 * 1024;

export function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}
