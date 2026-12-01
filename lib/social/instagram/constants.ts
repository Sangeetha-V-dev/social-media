import "server-only";

import { MB } from "../validation";

/**
 * Instagram API with Instagram Login (no Facebook Page needed). Professional accounts only
 * (Business or Creator). Facts checked against developers.facebook.com on 2026-11-29.
 */

export const INSTAGRAM_GRAPH_HOST = "https://graph.instagram.com";
export const INSTAGRAM_AUTHORIZE_URL = "https://www.instagram.com/oauth/authorize";
/** Short-lived token exchange lives on a different host and is not versioned. */
export const INSTAGRAM_TOKEN_URL = "https://api.instagram.com/oauth/access_token";

/** Old names (`business_basic`, …) were deprecated on 2025-01-27. All need Advanced Access. */
export const INSTAGRAM_SCOPES = [
  "instagram_business_basic",
  "instagram_business_content_publish",
  "instagram_business_manage_comments",
  "instagram_business_manage_messages",
  "instagram_business_manage_insights",
] as const;

export const INSTAGRAM_LIMITS = {
  maxCaptionLength: 2_200,
  maxHashtags: 30,
  maxMentions: 20,
  /** Carousel: 2 to 20 items. */
  minCarouselItems: 2,
  maxCarouselItems: 20,
  /** "JPEG is the only image format supported", at most 8 MB. */
  imageMimeTypes: ["image/jpeg"] as readonly string[],
  maxImageBytes: 8 * MB,
  /** Feed images: aspect ratio 4:5 to 1.91:1. */
  minImageAspect: 4 / 5,
  maxImageAspect: 1.91,
  videoMimeTypes: ["video/mp4", "video/quicktime"] as readonly string[],
  /** Reels: 3 seconds to 15 minutes, 300 MB, aspect 0.01:1 to 10:1. */
  reelMinSeconds: 3,
  reelMaxSeconds: 15 * 60,
  maxReelBytes: 300 * MB,
  minReelAspect: 0.01,
  maxReelAspect: 10,
  /** Story video: 3 to 60 seconds, 100 MB. */
  storyMinSeconds: 3,
  storyMaxSeconds: 60,
  maxStoryVideoBytes: 100 * MB,
  /** Image alt text: up to 1,000 characters (images only). */
  maxAltTextLength: 1_000,
  /** Direct messages: "UTF-8 and … 1000 bytes or less". */
  maxMessageBytes: 1_000,
  /** Account insights are fetched one day at a time; cap the range to keep the call count sane. */
  insightsMaxRangeDays: 30,
} as const;

/**
 * Publishing limit. The official pages disagree (50 in three references, 100 in one guide
 * section), so it is NEVER hard-coded: `content_publishing_limit` is read before publishing.
 */
export const INSTAGRAM_CONTAINER = {
  /** "querying a container's status once per minute, for no more than 5 minutes" */
  pollSeconds: 60,
  /** Large Reels can take longer than Meta's 5-minute guidance; give up after this many polls. */
  maxPolls: 15,
} as const;

export const INSTAGRAM_WEBHOOK_FIELDS = ["comments", "messages"] as const;

/** Account metrics valid with `metric_type=total_value&period=day`. `impressions` is deprecated. */
export const INSTAGRAM_ACCOUNT_METRICS = [
  "reach",
  "views",
  "accounts_engaged",
  "total_interactions",
  "likes",
  "comments",
  "saves",
  "shares",
] as const;

/** Media metrics. Note `saved` here, `saves` at account level. Stories have a different set. */
export const INSTAGRAM_MEDIA_METRICS = ["reach", "views", "likes", "comments", "saved", "shares", "total_interactions"] as const;
export const INSTAGRAM_STORY_METRICS = ["reach", "views", "shares", "replies", "total_interactions"] as const;
