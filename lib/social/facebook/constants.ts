import "server-only";

import { MB } from "../validation";

/**
 * Facebook Pages. Facts checked against developers.facebook.com on 2026-11-29.
 * The Graph version lives in meta-shared/graph.ts (one constant for all Meta adapters).
 */

export const FACEBOOK_GRAPH_HOST = "https://graph.facebook.com";
/**
 * Video uploads. UNVERIFIED combination: `file_url` is documented on the `/{page-id}/videos`
 * reference and the Video API guide uses this host, but no official sample shows both together.
 */
export const FACEBOOK_VIDEO_HOST = "https://graph-video.facebook.com";
export const FACEBOOK_DIALOG_HOST = "https://www.facebook.com";
/** Reels binary/hosted-file upload target returned by `video_reels` (`upload_url`). */
export const FACEBOOK_UPLOAD_HOSTS = ["rupload.facebook.com"] as const;

/**
 * Permissions (https://developers.facebook.com/docs/permissions). Each needs App Review
 * (Advanced Access) before it works for people without a role on the app.
 * Note: the blueprint's `pages_read_user_engagement` is not a real permission; the name is
 * `pages_read_user_content`.
 */
export const FACEBOOK_SCOPES = [
  "pages_show_list",
  "pages_manage_posts",
  "pages_read_engagement",
  "pages_manage_engagement",
  "pages_read_user_content",
  "pages_manage_metadata",
  "pages_messaging",
  "read_insights",
] as const;

/** A Page can be connected when the person has at least one of these tasks on it. */
export const FACEBOOK_REQUIRED_PAGE_TASKS = ["CREATE_CONTENT", "MODERATE", "MANAGE"] as const;

export const FACEBOOK_LIMITS = {
  /**
   * UNVERIFIED: 63,206 characters is the commonly quoted post limit, but the `/{page-id}/feed`
   * reference states no length limit. Used as the validation ceiling until confirmed.
   */
  maxTextLength: 63_206,
  /** "Files can not exceed 10MB." (page/photos reference) */
  maxPhotoBytes: 10 * MB,
  photoMimeTypes: ["image/jpeg", "image/bmp", "image/png", "image/gif", "image/tiff"] as readonly string[],
  /**
   * App-side cap. Meta documents no maximum for `attached_media`; this keeps one publishing
   * step inside the function time limit.
   */
  maxPhotosPerPost: 10,
  /** Reels: 3–90 seconds, 9:16, at least 540x960 (reels-publishing guide). */
  reelMinSeconds: 3,
  reelMaxSeconds: 90,
  reelAspectRatio: 9 / 16,
  reelMinWidth: 540,
  reelMinHeight: 960,
  /** "limited to 30 API-published posts within a 24-hour moving period" */
  reelsPerDay: 30,
  /** UNVERIFIED: the Send API reference could not be opened; 2,000 is the long-standing limit. */
  maxMessageLength: 2_000,
  /** Page Insights accepts at most 90 days per `since`/`until` range. */
  insightsMaxRangeDays: 90,
} as const;

/** Webhook fields subscribed per Page (`POST /{page-id}/subscribed_apps`). */
export const FACEBOOK_WEBHOOK_FIELDS = ["feed", "messages", "message_echoes"] as const;

/**
 * Page Insights metrics that are current on 2026-11-29. `page_impressions*`, `page_fans*`,
 * `post_impressions*` and `page_engaged_users` are deprecated and must not be requested
 * (https://developers.facebook.com/docs/platforminsights/page/deprecated-metrics).
 */
export const FACEBOOK_PAGE_METRICS = [
  "page_media_view",
  "page_total_media_view_unique",
  "page_follows",
  "page_post_engagements",
] as const;

export const FACEBOOK_POST_METRICS = [
  "post_media_view",
  "post_total_media_view_unique",
  "post_clicks",
  "post_reactions_by_type_total",
] as const;
