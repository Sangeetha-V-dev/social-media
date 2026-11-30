/**
 * Feature extraction: everything the bucket model uses is known before publishing.
 * Weekday and hour are read in the WORKSPACE time zone, not UTC.
 */
import { utcToZonedDateTime } from "@/lib/utils/timezone";

import {
  HOUR_BUCKETS,
  WEEKDAYS,
  type FeatureName,
  type HashtagBucket,
  type HourBucket,
  type PostFeatures,
  type PostInput,
  type TextLengthBucket,
  type Weekday,
} from "./types";

const HASHTAG_PATTERN = /(?:^|[^\p{L}\p{N}_#])#[\p{L}\p{N}_]+/gu;
const LINK_PATTERN = /\bhttps?:\/\/\S+/i;

/** Up to 80 characters is "short", up to 280 "medium", above that "long". */
export const TEXT_SHORT_MAX = 80;
export const TEXT_MEDIUM_MAX = 280;

export function weekdayAndHourInTimeZone(
  instant: Date,
  timeZone: string,
): { weekday: Weekday; hour: number } {
  const local = utcToZonedDateTime(instant, timeZone);
  const [year, month, day] = local.date.split("-").map(Number);
  const hour = Number(local.time.slice(0, 2));
  // getUTCDay: 0 = Sunday. WEEKDAYS starts on Monday.
  const sundayFirst = new Date(Date.UTC(year ?? 1970, (month ?? 1) - 1, day ?? 1)).getUTCDay();
  const weekday = WEEKDAYS[(sundayFirst + 6) % 7] ?? "mon";
  return { weekday, hour };
}

/** Three-hour bucket of a local hour: `19` -> `18-20`. */
export function hourBucket(hour: number): HourBucket {
  const index = Math.min(HOUR_BUCKETS.length - 1, Math.max(0, Math.floor(hour / 3)));
  return HOUR_BUCKETS[index] ?? "00-02";
}

export function textLengthBucket(text: string): TextLengthBucket {
  // Count code points, so an emoji is one character.
  const length = Array.from(text.trim()).length;
  if (length === 0) return "none";
  if (length <= TEXT_SHORT_MAX) return "short";
  if (length <= TEXT_MEDIUM_MAX) return "medium";
  return "long";
}

export function countHashtags(text: string): number {
  return text.match(HASHTAG_PATTERN)?.length ?? 0;
}

export function hashtagBucket(count: number): HashtagBucket {
  if (!(count >= 1)) return "0";
  if (count <= 3) return "1-3";
  if (count <= 10) return "4-10";
  return "11+";
}

export function hasLink(text: string): boolean {
  return LINK_PATTERN.test(text);
}

/**
 * Features of one post. Throws `TimeZoneError` for an unknown time zone or an
 * invalid date (see lib/utils/timezone.ts).
 */
export function extractFeatures(post: PostInput, timeZone: string): PostFeatures {
  const instant = post.publishedAt instanceof Date ? post.publishedAt : new Date(post.publishedAt);
  const { weekday, hour } = weekdayAndHourInTimeZone(instant, timeZone);
  return {
    weekday,
    hour,
    hour_bucket: hourBucket(hour),
    media_type: post.mediaType,
    text_length: textLengthBucket(post.text),
    has_link: (post.hasLink ?? hasLink(post.text)) ? "yes" : "no",
    hashtags: hashtagBucket(post.hashtagCount ?? countHashtags(post.text)),
    platform: post.platform,
  };
}

/** The bucket a post falls into for one model feature. */
export function featureValue(features: PostFeatures, feature: FeatureName): string {
  return features[feature];
}
