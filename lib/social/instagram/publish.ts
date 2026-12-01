import "server-only";

import { z } from "zod";

import { SocialApiError } from "../errors";
import { metaIdSchema } from "../meta-shared/graph";
import { parseDate } from "../parse";
import type {
  AdapterContext,
  ExternalPost,
  PostFingerprint,
  PublishInput,
  PublishMedia,
  PublishState,
  PublishStepResult,
  ValidationIssue,
} from "../types";
import {
  ASPECT_TOLERANCE,
  aspectRatio,
  codePointLength,
  countHashtags,
  countMentions,
  isHttpsUrl,
  issue,
} from "../validation";

import { instagramCall } from "./client";
import { INSTAGRAM_CONTAINER, INSTAGRAM_LIMITS } from "./constants";
import {
  instagramContainerStatusSchema,
  instagramMediaListSchema,
  instagramMediaSchema,
  instagramPublishingLimitSchema,
} from "./mappers";

/**
 * Instagram content publishing (checked 2026-11-29):
 * https://developers.facebook.com/docs/instagram-platform/content-publishing
 *
 * Flow: create a container (`POST /{ig-id}/media`) → wait until its `status_code` is
 * `FINISHED` → `POST /{ig-id}/media_publish`. Media must be at a public URL; Meta fetches it.
 * The state is saved after the container exists, so a retry never creates a second one.
 *
 * Not possible through the API: text-only posts, clickable links, link or poll stickers on
 * Stories, editing a published post, personal accounts.
 * Not built: video items inside a carousel (UNVERIFIED on 2026-11-29: the reference as read
 * says Reels cannot be carousel items and the `media_type=VIDEO` child form was not confirmed);
 * the resumable upload protocol (documented for Facebook Login apps only).
 */

export const instagramOptionsSchema = z.object({
  /** `feed`: image, carousel or (for a video) a Reel. `story`: a 24-hour Story. */
  mediaType: z.enum(["feed", "reel", "story"]).default("feed"),
  /** Reels only: also show the Reel in the feed grid. */
  shareToFeed: z.boolean().optional(),
  /** Reels only: public HTTPS URL of a JPEG cover image. */
  coverUrl: z.url().optional(),
});

const stateSchema = z.discriminatedUnion("step", [
  /** Carousel children exist; the parent container is next. */
  z.object({ step: z.literal("children"), childIds: z.array(z.string()).min(2) }),
  /** The container to publish exists; waiting for `FINISHED`, then publishing. */
  z.object({ step: z.literal("container"), containerId: z.string(), polls: z.number().int().min(0) }),
]);

type Format = "image" | "reel" | "story" | "carousel";

function formatOf(input: PublishInput, mediaType: "feed" | "reel" | "story"): Format {
  if (mediaType === "story") return "story";
  if (input.media.length > 1) return "carousel";
  if (mediaType === "reel" || input.media[0]?.kind === "video") return "reel";
  return "image";
}

function checkImage(media: PublishMedia, field: string, feed: boolean, issues: ValidationIssue[]): void {
  if (!INSTAGRAM_LIMITS.imageMimeTypes.includes(media.mimeType)) {
    issues.push(issue("unsupported_format", field, "Instagram accepts JPEG images only."));
  }
  if (media.sizeBytes > INSTAGRAM_LIMITS.maxImageBytes) {
    issues.push(issue("media_too_large", field, "Instagram images can be at most 8 MB.", { limit: INSTAGRAM_LIMITS.maxImageBytes }));
  }
  const ratio = aspectRatio(media);
  if (
    feed &&
    ratio !== null &&
    (ratio < INSTAGRAM_LIMITS.minImageAspect - ASPECT_TOLERANCE || ratio > INSTAGRAM_LIMITS.maxImageAspect + ASPECT_TOLERANCE)
  ) {
    issues.push(issue("aspect_ratio", field, "Instagram feed images must be between 4:5 and 1.91:1."));
  }
  if (media.altText && codePointLength(media.altText) > INSTAGRAM_LIMITS.maxAltTextLength) {
    issues.push(issue("alt_text_too_long", field, "Instagram alt text can have at most 1,000 characters.", { limit: INSTAGRAM_LIMITS.maxAltTextLength }));
  }
}

function checkVideo(media: PublishMedia, field: string, story: boolean, issues: ValidationIssue[]): void {
  const minSeconds = story ? INSTAGRAM_LIMITS.storyMinSeconds : INSTAGRAM_LIMITS.reelMinSeconds;
  const maxSeconds = story ? INSTAGRAM_LIMITS.storyMaxSeconds : INSTAGRAM_LIMITS.reelMaxSeconds;
  const maxBytes = story ? INSTAGRAM_LIMITS.maxStoryVideoBytes : INSTAGRAM_LIMITS.maxReelBytes;
  const label = story ? "An Instagram Story video" : "An Instagram Reel";
  if (!INSTAGRAM_LIMITS.videoMimeTypes.includes(media.mimeType)) {
    issues.push(issue("unsupported_format", field, "Instagram videos must be MP4 or MOV."));
  }
  if (media.sizeBytes > maxBytes) {
    issues.push(issue("media_too_large", field, `${label} can be at most ${Math.round(maxBytes / 1024 / 1024)} MB.`, { limit: maxBytes }));
  }
  if (media.durationMs === null) {
    issues.push(issue("media_details_unknown", field, "The video's length is not known, so it could not be checked.", { severity: "warning" }));
  } else if (media.durationMs < minSeconds * 1000 || media.durationMs > maxSeconds * 1000) {
    issues.push(
      issue("duration_out_of_range", field, `${label} must be ${minSeconds} seconds to ${story ? "60 seconds" : "15 minutes"} long.`, {
        limit: maxSeconds,
      }),
    );
  }
  const ratio = aspectRatio(media);
  if (!story && ratio !== null && (ratio < INSTAGRAM_LIMITS.minReelAspect || ratio > INSTAGRAM_LIMITS.maxReelAspect)) {
    issues.push(issue("aspect_ratio", field, "An Instagram Reel must be between 0.01:1 and 10:1."));
  }
}

export function validateInstagramPost(input: PublishInput): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const options = instagramOptionsSchema.safeParse(input.options);
  if (!options.success) return [issue("invalid_options", "options", "The Instagram options are not valid.")];

  if (input.media.length === 0) {
    issues.push(issue("media_required", "media", "Instagram posts need a photo or a video. Text-only posts are not supported by Instagram."));
    return issues;
  }
  if (input.media.some((media) => media.kind !== "image" && media.kind !== "video")) {
    issues.push(issue("unsupported_media", "media", "Instagram accepts JPEG photos and MP4 or MOV videos."));
  }
  if (codePointLength(input.text) > INSTAGRAM_LIMITS.maxCaptionLength) {
    issues.push(issue("text_too_long", "text", "Instagram captions can have at most 2,200 characters.", { limit: INSTAGRAM_LIMITS.maxCaptionLength }));
  }
  if (countHashtags(input.text) > INSTAGRAM_LIMITS.maxHashtags) {
    issues.push(issue("too_many_hashtags", "text", "Instagram allows at most 30 hashtags.", { limit: INSTAGRAM_LIMITS.maxHashtags }));
  }
  if (countMentions(input.text) > INSTAGRAM_LIMITS.maxMentions) {
    issues.push(issue("too_many_mentions", "text", "Instagram allows at most 20 @mentions.", { limit: INSTAGRAM_LIMITS.maxMentions }));
  }
  if (input.linkUrl) {
    issues.push(issue("link_not_supported", "linkUrl", "Instagram does not make links clickable. The link is not added to the post.", { severity: "warning" }));
  }
  input.media.forEach((media, index) => {
    if (!isHttpsUrl(media.url)) issues.push(issue("media_url_not_public", `media[${index}]`, "The media file needs a public HTTPS address."));
  });

  const format = formatOf(input, options.data.mediaType);
  if (format === "carousel") {
    if (input.media.length > INSTAGRAM_LIMITS.maxCarouselItems) {
      issues.push(issue("too_many_media", "media", "An Instagram carousel can have at most 20 items.", { limit: INSTAGRAM_LIMITS.maxCarouselItems }));
    }
    input.media.forEach((media, index) => {
      if (media.kind === "video") {
        issues.push(issue("carousel_video_not_supported", `media[${index}]`, "Videos inside an Instagram carousel are not supported yet. Use photos only."));
      } else {
        checkImage(media, `media[${index}]`, true, issues);
      }
    });
    if (options.data.mediaType === "reel") issues.push(issue("reel_needs_one_video", "media", "An Instagram Reel needs exactly one video."));
  } else if (format === "story") {
    if (input.media.length !== 1) {
      issues.push(issue("story_needs_one_media", "media", "An Instagram Story has exactly one photo or video.", { limit: 1 }));
    }
    const media = input.media[0]!;
    if (media.kind === "video") checkVideo(media, "media[0]", true, issues);
    else checkImage(media, "media[0]", false, issues);
    if (input.text.trim().length > 0) {
      issues.push(issue("story_caption_ignored", "text", "Instagram Stories published through the API have no caption.", { severity: "warning" }));
    }
  } else if (format === "reel") {
    const media = input.media[0]!;
    if (media.kind !== "video") issues.push(issue("reel_needs_one_video", "media", "An Instagram Reel needs exactly one video."));
    else checkVideo(media, "media[0]", false, issues);
  } else {
    checkImage(input.media[0]!, "media[0]", true, issues);
  }
  return issues;
}

async function createContainer(ctx: AdapterContext, form: Record<string, string>): Promise<string> {
  const container = await instagramCall(
    {
      method: "POST",
      path: `/${ctx.externalAccountId}/media`,
      pathTemplate: "/{ig-id}/media",
      accessToken: ctx.accessToken,
      form,
      now: ctx.now,
    },
    metaIdSchema,
  );
  return container.id;
}

function imageForm(media: PublishMedia): Record<string, string> {
  return { image_url: media.url, ...(media.altText ? { alt_text: media.altText } : {}) };
}

/** Reads the publishing limit at run time and refuses to start when it is used up. */
async function assertPublishingQuota(ctx: AdapterContext): Promise<void> {
  const limit = await instagramCall(
    {
      method: "GET",
      path: `/${ctx.externalAccountId}/content_publishing_limit`,
      pathTemplate: "/{ig-id}/content_publishing_limit",
      accessToken: ctx.accessToken,
      query: { fields: "config,quota_usage" },
      now: ctx.now,
    },
    instagramPublishingLimitSchema,
  );
  const entry = limit.data[0]!;
  const total = entry.config?.quota_total;
  if (total !== undefined && entry.quota_usage >= total) {
    throw new SocialApiError({
      category: "rate_limit",
      platform: "instagram",
      code: "publishing_limit_reached",
      endpoint: "/{ig-id}/content_publishing_limit",
      // The window is rolling, so the exact reset time is not known: look again in an hour.
      retryAfterSeconds: 3600,
      message: `Instagram's publishing limit of ${total} posts in 24 hours has been reached.`,
    });
  }
}

async function start(ctx: AdapterContext, input: PublishInput): Promise<PublishStepResult> {
  const options = instagramOptionsSchema.parse(input.options);
  const format = formatOf(input, options.mediaType);
  await assertPublishingQuota(ctx);

  if (format === "carousel") {
    const childIds: string[] = [];
    for (const media of input.media) {
      childIds.push(await createContainer(ctx, { ...imageForm(media), is_carousel_item: "true" }));
    }
    return { kind: "continue", state: { step: "children", childIds }, retryAfterSeconds: 0 };
  }

  const media = input.media[0]!;
  let form: Record<string, string>;
  if (format === "story") {
    form = { media_type: "STORIES", ...(media.kind === "video" ? { video_url: media.url } : { image_url: media.url }) };
  } else if (format === "reel") {
    form = {
      media_type: "REELS",
      video_url: media.url,
      ...(input.text ? { caption: input.text } : {}),
      ...(options.shareToFeed === undefined ? {} : { share_to_feed: String(options.shareToFeed) }),
      ...(options.coverUrl ? { cover_url: options.coverUrl } : {}),
    };
  } else {
    form = { ...imageForm(media), ...(input.text ? { caption: input.text } : {}) };
  }
  const containerId = await createContainer(ctx, form);
  return {
    kind: "continue",
    state: { step: "container", containerId, polls: 0 },
    // Images are ready at once; videos need processing time.
    retryAfterSeconds: media.kind === "video" ? INSTAGRAM_CONTAINER.pollSeconds : 0,
  };
}

async function readContainer(ctx: AdapterContext, containerId: string) {
  return instagramCall(
    {
      method: "GET",
      path: `/${containerId}`,
      pathTemplate: "/{container-id}",
      accessToken: ctx.accessToken,
      query: { fields: "status_code,status" },
      now: ctx.now,
    },
    instagramContainerStatusSchema,
  );
}

async function readMedia(ctx: AdapterContext, mediaId: string) {
  try {
    return await instagramCall(
      {
        method: "GET",
        path: `/${mediaId}`,
        pathTemplate: "/{media-id}",
        accessToken: ctx.accessToken,
        query: { fields: "id,permalink,timestamp" },
        now: ctx.now,
      },
      instagramMediaSchema,
    );
  } catch {
    // The post is published; a missing permalink must not turn that into a failure.
    return null;
  }
}

async function finish(ctx: AdapterContext, containerId: string, polls: number): Promise<PublishStepResult> {
  const container = await readContainer(ctx, containerId);

  if (container.status_code === "IN_PROGRESS") {
    if (polls + 1 >= INSTAGRAM_CONTAINER.maxPolls) {
      throw new SocialApiError({
        category: "media",
        platform: "instagram",
        code: "container_processing_timeout",
        endpoint: "/{container-id}",
        message: "Instagram is still processing the media.",
      });
    }
    return {
      kind: "continue",
      state: { step: "container", containerId, polls: polls + 1 },
      retryAfterSeconds: INSTAGRAM_CONTAINER.pollSeconds,
    };
  }
  if (container.status_code === "PUBLISHED") {
    // An earlier publish request went through but its answer was lost. The container does not
    // name the post it became, so this is an unknown outcome for the verification step.
    throw new SocialApiError({
      category: "unknown",
      platform: "instagram",
      code: "container_already_published",
      endpoint: "/{container-id}",
      outcomeUnknown: true,
      message: "Instagram reports this post as already published.",
    });
  }
  if (container.status_code !== "FINISHED") {
    // ERROR or EXPIRED (containers expire after 24 hours).
    throw new SocialApiError({
      category: "media",
      platform: "instagram",
      code: `container_${container.status_code.toLowerCase()}`,
      endpoint: "/{container-id}",
      message: container.status ?? "Instagram could not process the media.",
    });
  }

  const published = await instagramCall(
    {
      method: "POST",
      path: `/${ctx.externalAccountId}/media_publish`,
      pathTemplate: "/{ig-id}/media_publish",
      accessToken: ctx.accessToken,
      form: { creation_id: containerId },
      commit: true,
      now: ctx.now,
    },
    metaIdSchema,
  );
  const media = await readMedia(ctx, published.id);
  return { kind: "done", externalPostId: published.id, externalPostUrl: media?.permalink ?? null };
}

export async function publishToInstagram(
  ctx: AdapterContext,
  input: PublishInput,
  rawState: PublishState | null,
): Promise<PublishStepResult> {
  if (rawState === null) return start(ctx, input);

  const state = stateSchema.safeParse(rawState);
  if (!state.success) {
    throw new SocialApiError({
      category: "validation",
      platform: "instagram",
      code: "invalid_publish_state",
      message: "The saved publishing progress for this post cannot be read.",
    });
  }
  if (state.data.step === "children") {
    const containerId = await createContainer(ctx, {
      media_type: "CAROUSEL",
      children: state.data.childIds.join(","),
      ...(input.text ? { caption: input.text } : {}),
    });
    return { kind: "continue", state: { step: "container", containerId, polls: 0 }, retryAfterSeconds: 0 };
  }
  return finish(ctx, state.data.containerId, state.data.polls);
}

/**
 * Looks for a post that an unanswered `media_publish` may have created: the newest media of
 * the account with the same caption, created after the job was first sent.
 * A Story or a post without caption cannot be matched reliably, so the person decides.
 */
export async function findRecentInstagramPost(
  ctx: AdapterContext,
  fingerprint: PostFingerprint,
): Promise<ExternalPost | null> {
  const text = fingerprint.text.trim();
  if (text.length === 0) return null;
  const list = await instagramCall(
    {
      method: "GET",
      path: `/${ctx.externalAccountId}/media`,
      pathTemplate: "/{ig-id}/media",
      accessToken: ctx.accessToken,
      query: { fields: "id,caption,permalink,timestamp", limit: 25 },
      now: ctx.now,
    },
    instagramMediaListSchema,
  );
  for (const media of list.data) {
    const createdAt = parseDate(media.timestamp);
    if (media.caption?.trim() === text && createdAt !== null && createdAt.getTime() >= fingerprint.notBefore.getTime()) {
      return { externalPostId: media.id, externalPostUrl: media.permalink ?? null, publishedAt: createdAt };
    }
  }
  return null;
}
