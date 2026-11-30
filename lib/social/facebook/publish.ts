import "server-only";

import { z } from "zod";

import { SocialApiError } from "../errors";
import { UPLOAD_TIMEOUT_MS, assertPlatformUrl, socialFetch } from "../http";
import { metaErrorFromResponse, metaIdSchema, metaSuccessSchema } from "../meta-shared/graph";
import { parseDate, parseResponse } from "../parse";
import type {
  AdapterContext,
  ExternalPost,
  PostFingerprint,
  PublishInput,
  PublishState,
  PublishStepResult,
  ValidationIssue,
} from "../types";
import { ASPECT_TOLERANCE, aspectRatio, codePointLength, isHttpsUrl, issue } from "../validation";

import { facebookCall } from "./client";
import { FACEBOOK_LIMITS, FACEBOOK_UPLOAD_HOSTS, FACEBOOK_VIDEO_HOST } from "./constants";
import {
  absoluteFacebookUrl,
  facebookPhotoSchema,
  facebookPostListSchema,
  facebookPostSchema,
  facebookReelStartSchema,
  facebookVideoStatusSchema,
} from "./mappers";

/**
 * Publishing to a Facebook Page (checked 2026-11-29):
 * https://developers.facebook.com/docs/pages-api/posts
 * https://developers.facebook.com/docs/video-api/guides/reels-publishing
 *
 * Not offered, because the official API does not have it: Groups, personal timelines, polls.
 * Native scheduling (`scheduled_publish_time`) is deliberately not used: the app schedules.
 */

export const facebookOptionsSchema = z.object({
  /** `reel` publishes one vertical video through the Reels API. Default: a normal Page post. */
  format: z.enum(["post", "reel"]).default("post"),
  /** Video title. */
  title: z.string().max(255).optional(),
});

const stateSchema = z.discriminatedUnion("step", [
  /** Unpublished photos are uploaded; the feed post that attaches them is next. */
  z.object({ step: z.literal("photos_uploaded"), photoIds: z.array(z.string()).min(1) }),
  /** The reel file was handed to Meta; `finish` (the publishing call) is next. */
  z.object({ step: z.literal("reel_uploaded"), videoId: z.string() }),
  /** `finish` was accepted; waiting for processing and publishing. */
  z.object({ step: z.literal("reel_publishing"), videoId: z.string(), polls: z.number().int().min(0) }),
]);

const REEL_POLL_SECONDS = 30;
const REEL_MAX_POLLS = 20;

export function validateFacebookPost(input: PublishInput): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const options = facebookOptionsSchema.safeParse(input.options);
  if (!options.success) {
    issues.push(issue("invalid_options", "options", "The Facebook options are not valid."));
    return issues;
  }
  const images = input.media.filter((media) => media.kind === "image" || media.kind === "gif");
  const videos = input.media.filter((media) => media.kind === "video");
  const others = input.media.length - images.length - videos.length;

  if (codePointLength(input.text) > FACEBOOK_LIMITS.maxTextLength) {
    issues.push(
      issue("text_too_long", "text", `Facebook posts can have at most ${FACEBOOK_LIMITS.maxTextLength} characters.`, {
        limit: FACEBOOK_LIMITS.maxTextLength,
      }),
    );
  }
  if (input.text.trim().length === 0 && input.media.length === 0 && !input.linkUrl) {
    issues.push(issue("empty_post", "text", "Add text, a link or media."));
  }
  if (others > 0) issues.push(issue("unsupported_media", "media", "Facebook posts accept photos and videos only."));
  if (images.length > 0 && videos.length > 0) {
    issues.push(issue("mixed_media", "media", "A Facebook post cannot mix photos and videos through the API."));
  }
  if (videos.length > 1) {
    issues.push(issue("too_many_videos", "media", "A Facebook post can have one video.", { limit: 1 }));
  }
  if (images.length > FACEBOOK_LIMITS.maxPhotosPerPost) {
    issues.push(
      issue("too_many_media", "media", `Attach at most ${FACEBOOK_LIMITS.maxPhotosPerPost} photos.`, {
        limit: FACEBOOK_LIMITS.maxPhotosPerPost,
      }),
    );
  }
  if (input.linkUrl && !isHttpsUrl(input.linkUrl) && !input.linkUrl.startsWith("http://")) {
    issues.push(issue("invalid_link", "linkUrl", "The link is not a valid web address."));
  }
  if (input.linkUrl && input.media.length > 0) {
    issues.push(
      issue("link_ignored", "linkUrl", "Facebook shows no link preview on a post with media. Put the link in the text.", {
        severity: "warning",
      }),
    );
  }

  input.media.forEach((media, index) => {
    const field = `media[${index}]`;
    if (!isHttpsUrl(media.url)) issues.push(issue("media_url_not_public", field, "The media file needs a public HTTPS address."));
    if (media.kind === "image" || media.kind === "gif") {
      if (media.sizeBytes > FACEBOOK_LIMITS.maxPhotoBytes) {
        issues.push(issue("media_too_large", field, "Facebook photos can be at most 10 MB.", { limit: FACEBOOK_LIMITS.maxPhotoBytes }));
      }
      if (!FACEBOOK_LIMITS.photoMimeTypes.includes(media.mimeType)) {
        issues.push(issue("unsupported_format", field, "Facebook photos must be JPEG, PNG, GIF, BMP or TIFF."));
      }
    }
  });

  if (options.data.format === "reel") {
    const video = videos[0];
    if (!video || input.media.length !== 1) {
      issues.push(issue("reel_needs_one_video", "media", "A Facebook Reel needs exactly one video."));
    } else {
      const seconds = video.durationMs === null ? null : video.durationMs / 1000;
      if (seconds !== null && (seconds < FACEBOOK_LIMITS.reelMinSeconds || seconds > FACEBOOK_LIMITS.reelMaxSeconds)) {
        issues.push(
          issue("duration_out_of_range", "media[0]", "A Facebook Reel must be 3 to 90 seconds long.", {
            limit: FACEBOOK_LIMITS.reelMaxSeconds,
          }),
        );
      }
      const ratio = aspectRatio(video);
      if (ratio !== null && Math.abs(ratio - FACEBOOK_LIMITS.reelAspectRatio) > ASPECT_TOLERANCE) {
        issues.push(issue("aspect_ratio", "media[0]", "A Facebook Reel must be vertical 9:16."));
      }
      if (
        video.width !== null &&
        video.height !== null &&
        (video.width < FACEBOOK_LIMITS.reelMinWidth || video.height < FACEBOOK_LIMITS.reelMinHeight)
      ) {
        issues.push(issue("resolution_too_low", "media[0]", "A Facebook Reel must be at least 540 x 960 pixels."));
      }
      if (seconds === null || ratio === null) {
        issues.push(
          issue("media_details_unknown", "media[0]", "The video's length or size is not known, so the Reel rules could not be checked.", {
            severity: "warning",
          }),
        );
      }
    }
  }
  return issues;
}

async function permalinkOf(ctx: AdapterContext, id: string, template: string): Promise<string | null> {
  try {
    const post = await facebookCall(
      { method: "GET", path: `/${id}`, pathTemplate: template, accessToken: ctx.accessToken, query: { fields: "permalink_url" }, now: ctx.now },
      z.object({ permalink_url: z.string().optional() }),
    );
    return absoluteFacebookUrl(post.permalink_url);
  } catch {
    // The post exists; a missing link must not turn a published post into a failure.
    return null;
  }
}

async function done(ctx: AdapterContext, id: string, template: string): Promise<PublishStepResult> {
  return { kind: "done", externalPostId: id, externalPostUrl: await permalinkOf(ctx, id, template) };
}

async function publishFeed(
  ctx: AdapterContext,
  input: PublishInput,
  photoIds: readonly string[],
): Promise<PublishStepResult> {
  const form: Record<string, string> = {};
  if (input.text) form.message = input.text;
  if (input.linkUrl && photoIds.length === 0) form.link = input.linkUrl;
  photoIds.forEach((id, index) => {
    form[`attached_media[${index}]`] = JSON.stringify({ media_fbid: id });
  });
  const post = await facebookCall(
    {
      method: "POST",
      path: `/${ctx.externalAccountId}/feed`,
      pathTemplate: "/{page-id}/feed",
      accessToken: ctx.accessToken,
      form,
      commit: true,
      now: ctx.now,
    },
    metaIdSchema,
  );
  return done(ctx, post.id, "/{post-id}");
}

async function uploadPhoto(ctx: AdapterContext, input: PublishInput, index: number, published: boolean) {
  const media = input.media[index]!;
  return facebookCall(
    {
      method: "POST",
      path: `/${ctx.externalAccountId}/photos`,
      pathTemplate: "/{page-id}/photos",
      accessToken: ctx.accessToken,
      form: {
        url: media.url,
        published: String(published),
        // `message` is deprecated on this edge; the parameter is `caption`.
        ...(published && input.text ? { caption: input.text } : {}),
      },
      commit: published,
      timeoutMs: UPLOAD_TIMEOUT_MS,
      now: ctx.now,
    },
    facebookPhotoSchema,
  );
}

async function startReel(ctx: AdapterContext, input: PublishInput): Promise<PublishStepResult> {
  const started = await facebookCall(
    {
      method: "POST",
      path: `/${ctx.externalAccountId}/video_reels`,
      pathTemplate: "/{page-id}/video_reels",
      accessToken: ctx.accessToken,
      form: { upload_phase: "start" },
      now: ctx.now,
    },
    facebookReelStartSchema,
  );
  // Meta fetches the file itself from the public URL given in the `file_url` header.
  const pathTemplate = "/video-upload/{video-id}";
  const upload = await socialFetch({
    platform: "facebook",
    method: "POST",
    url: assertPlatformUrl("facebook", started.upload_url, FACEBOOK_UPLOAD_HOSTS),
    pathTemplate,
    accessToken: ctx.accessToken,
    authScheme: "OAuth",
    headers: { file_url: input.media[0]!.url },
    timeoutMs: UPLOAD_TIMEOUT_MS,
    now: ctx.now,
  });
  if (!upload.ok) throw metaErrorFromResponse("facebook", upload, { pathTemplate, now: ctx.now });
  parseResponse(metaSuccessSchema, upload.json, { platform: "facebook", endpoint: pathTemplate });
  return { kind: "continue", state: { step: "reel_uploaded", videoId: started.video_id }, retryAfterSeconds: 0 };
}

async function finishReel(ctx: AdapterContext, input: PublishInput, videoId: string): Promise<PublishStepResult> {
  const options = facebookOptionsSchema.parse(input.options);
  await facebookCall(
    {
      method: "POST",
      path: `/${ctx.externalAccountId}/video_reels`,
      pathTemplate: "/{page-id}/video_reels",
      accessToken: ctx.accessToken,
      form: {
        upload_phase: "finish",
        video_id: videoId,
        video_state: "PUBLISHED",
        ...(input.text ? { description: input.text } : {}),
        ...(options.title ? { title: options.title } : {}),
      },
      commit: true,
      now: ctx.now,
    },
    metaSuccessSchema,
  );
  return {
    kind: "continue",
    state: { step: "reel_publishing", videoId, polls: 0 },
    retryAfterSeconds: REEL_POLL_SECONDS,
  };
}

async function readVideoStatus(ctx: AdapterContext, videoId: string) {
  return facebookCall(
    {
      method: "GET",
      path: `/${videoId}`,
      pathTemplate: "/{video-id}",
      accessToken: ctx.accessToken,
      query: { fields: "status,permalink_url" },
      now: ctx.now,
    },
    facebookVideoStatusSchema,
  );
}

async function pollReel(ctx: AdapterContext, videoId: string, polls: number): Promise<PublishStepResult> {
  const video = await readVideoStatus(ctx, videoId);
  const status = video.status;
  if (status?.publishing_phase?.publish_status === "published") {
    return { kind: "done", externalPostId: videoId, externalPostUrl: absoluteFacebookUrl(video.permalink_url) };
  }
  const failed =
    status?.video_status === "error" ||
    status?.processing_phase?.status === "error" ||
    status?.publishing_phase?.status === "error" ||
    status?.publishing_phase?.publish_status === "error";
  if (failed || polls + 1 >= REEL_MAX_POLLS) {
    throw new SocialApiError({
      category: "media",
      platform: "facebook",
      code: failed ? "reel_processing_failed" : "reel_processing_timeout",
      endpoint: "/{video-id}",
      message: failed
        ? (status?.processing_phase?.error?.message ?? "Facebook could not process the Reel video.")
        : "Facebook is still processing the Reel video.",
    });
  }
  return {
    kind: "continue",
    state: { step: "reel_publishing", videoId, polls: polls + 1 },
    retryAfterSeconds: REEL_POLL_SECONDS,
  };
}

export async function publishToFacebook(
  ctx: AdapterContext,
  input: PublishInput,
  rawState: PublishState | null,
): Promise<PublishStepResult> {
  if (rawState !== null) {
    const state = stateSchema.safeParse(rawState);
    if (!state.success) {
      throw new SocialApiError({
        category: "validation",
        platform: "facebook",
        code: "invalid_publish_state",
        message: "The saved publishing progress for this post cannot be read.",
      });
    }
    if (state.data.step === "photos_uploaded") return publishFeed(ctx, input, state.data.photoIds);
    if (state.data.step === "reel_uploaded") return finishReel(ctx, input, state.data.videoId);
    return pollReel(ctx, state.data.videoId, state.data.polls);
  }

  const options = facebookOptionsSchema.parse(input.options);
  const videos = input.media.filter((media) => media.kind === "video");
  const images = input.media.filter((media) => media.kind !== "video");

  if (options.format === "reel") return startReel(ctx, input);

  if (videos.length === 1) {
    const video = await facebookCall(
      {
        method: "POST",
        host: FACEBOOK_VIDEO_HOST,
        path: `/${ctx.externalAccountId}/videos`,
        pathTemplate: "/{page-id}/videos",
        accessToken: ctx.accessToken,
        form: {
          file_url: videos[0]!.url,
          ...(input.text ? { description: input.text } : {}),
          ...(options.title ? { title: options.title } : {}),
        },
        commit: true,
        timeoutMs: UPLOAD_TIMEOUT_MS,
        now: ctx.now,
      },
      metaIdSchema,
    );
    return done(ctx, video.id, "/{video-id}");
  }

  if (images.length === 1) {
    const photo = await uploadPhoto(ctx, input, 0, true);
    return done(ctx, photo.post_id ?? photo.id, "/{post-id}");
  }

  if (images.length > 1) {
    // Unpublished photos are kept about 24 hours; the next step attaches them to one post.
    const photoIds: string[] = [];
    for (let index = 0; index < input.media.length; index += 1) {
      photoIds.push((await uploadPhoto(ctx, input, index, false)).id);
    }
    return { kind: "continue", state: { step: "photos_uploaded", photoIds }, retryAfterSeconds: 0 };
  }

  return publishFeed(ctx, input, []);
}

/**
 * Looks for a post that an unanswered publish request may have created.
 * A reel is checked through its saved video id; other posts by text among the Page's recent posts.
 */
export async function findRecentFacebookPost(
  ctx: AdapterContext,
  fingerprint: PostFingerprint,
): Promise<ExternalPost | null> {
  const state = fingerprint.state === null ? null : stateSchema.safeParse(fingerprint.state);
  if (state?.success && state.data.step !== "photos_uploaded") {
    const video = await readVideoStatus(ctx, state.data.videoId);
    if (video.status?.publishing_phase?.publish_status !== "published") return null;
    return {
      externalPostId: state.data.videoId,
      externalPostUrl: absoluteFacebookUrl(video.permalink_url),
      publishedAt: null,
    };
  }

  const text = fingerprint.text.trim();
  // Without text there is nothing reliable to match on: the person decides.
  if (text.length === 0) return null;
  const posts = await facebookCall(
    {
      method: "GET",
      path: `/${ctx.externalAccountId}/published_posts`,
      pathTemplate: "/{page-id}/published_posts",
      accessToken: ctx.accessToken,
      query: { fields: "id,message,created_time,permalink_url", limit: 25 },
      now: ctx.now,
    },
    facebookPostListSchema,
  );
  const match = posts.data.find((post: z.infer<typeof facebookPostSchema>) => {
    const createdAt = parseDate(post.created_time);
    return (
      post.message?.trim() === text && createdAt !== null && createdAt.getTime() >= fingerprint.notBefore.getTime()
    );
  });
  if (!match) return null;
  return {
    externalPostId: match.id,
    externalPostUrl: absoluteFacebookUrl(match.permalink_url),
    publishedAt: parseDate(match.created_time),
  };
}
