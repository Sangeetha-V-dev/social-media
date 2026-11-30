import "server-only";

/**
 * YouTube (Google OAuth + YouTube Data API v3 + YouTube Analytics API v2).
 * Facts checked against developers.google.com on 2026-11-29. The Data API is unversioned
 * beyond `v3`, so there is no sunset date to track.
 */

export const GOOGLE_AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_REVOKE_URL = "https://oauth2.googleapis.com/revoke";
export const YOUTUBE_API_BASE = "https://www.googleapis.com/youtube/v3";
export const YOUTUBE_UPLOAD_URL = "https://www.googleapis.com/upload/youtube/v3/videos";
export const YOUTUBE_ANALYTICS_URL = "https://youtubeanalytics.googleapis.com/v2/reports";
/** Hosts a resumable upload session URI may point to. */
export const YOUTUBE_UPLOAD_HOSTS = ["googleapis.com"] as const;

const SCOPE = "https://www.googleapis.com/auth/";
/**
 * `youtube.upload` (upload), `youtube.force-ssl` (comments), `youtube.readonly` (channel and
 * video data), `yt-analytics.readonly` (reports). A public app using them needs Google's OAuth
 * verification; in "Testing" status refresh tokens expire after 7 days.
 */
export const YOUTUBE_SCOPES = [
  `${SCOPE}youtube.upload`,
  `${SCOPE}youtube.force-ssl`,
  `${SCOPE}youtube.readonly`,
  `${SCOPE}yt-analytics.readonly`,
] as const;

export const YOUTUBE_LIMITS = {
  /** "maximum length of 100 characters"; `<` and `>` are not allowed. */
  maxTitleLength: 100,
  /** Description: at most 5,000 BYTES; `<` and `>` are not allowed. */
  maxDescriptionBytes: 5_000,
  /** Tags: 500 characters in total; commas count, a tag with a space counts 2 more (quotes). */
  maxTagsLength: 500,
  /** 256 GB. (The 12-hour length limit could not be confirmed on the pages read: not enforced.) */
  maxVideoBytes: 256 * 1024 * 1024 * 1024,
} as const;

/**
 * Quota (https://developers.google.com/youtube/v3/determine_quota_cost): `videos.insert` has
 * its own bucket of 100 calls per day (1 unit per call); `search.list` likewise; everything
 * else shares 10,000 units per day. Writes to comments cost 50 units, list calls 1 unit.
 * Daily quotas reset at midnight Pacific Time.
 */
export const YOUTUBE_QUOTA = {
  uploadsPerDay: 100,
  unitsPerDay: 10_000,
  commentWriteUnits: 50,
  listUnits: 1,
  resetTimeZone: "America/Los_Angeles",
} as const;

export const YOUTUBE_UPLOAD = {
  /** Must be a multiple of 256 KB and the same for every chunk but the last. 8 MB. */
  chunkBytes: 32 * 256 * 1024,
  /** One publishing step stops sending new chunks after this long and saves its progress. */
  stepBudgetMs: 45_000,
} as const;

export const YOUTUBE_PUSH_HUB_URL = "https://pubsubhubbub.appspot.com/subscribe";

export function youtubePushTopic(channelId: string): string {
  return `https://www.youtube.com/xml/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`;
}

/** The standard watch address. (Not stated on the API pages read; it is YouTube's public URL form.) */
export function youtubeVideoUrl(videoId: string): string {
  return `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
}
