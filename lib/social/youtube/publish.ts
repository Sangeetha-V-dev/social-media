import "server-only";

import { z } from "zod";

import { SocialApiError, unexpectedResponseError } from "../errors";
import { UPLOAD_TIMEOUT_MS, assertPlatformUrl, fetchMediaBytes, socialFetch, type SocialResponse } from "../http";
import type {
  AdapterContext,
  ExternalPost,
  PostFingerprint,
  PublishInput,
  PublishState,
  PublishStepResult,
  ValidationIssue,
} from "../types";
import { codePointLength, isHttpsUrl, issue, utf8ByteLength } from "../validation";

import { googleErrorFromResponse, googleRaw } from "./client";
import { YOUTUBE_LIMITS, YOUTUBE_UPLOAD, YOUTUBE_UPLOAD_HOSTS, YOUTUBE_UPLOAD_URL, youtubeVideoUrl } from "./constants";
import { youtubeVideoSchema } from "./mappers";

/**
 * YouTube video upload with the resumable protocol (checked 2026-11-29):
 * https://developers.google.com/youtube/v3/guides/using_resumable_upload_protocol
 * https://developers.google.com/youtube/v3/docs/videos/insert
 *
 * Step 1 opens an upload session (`200` + `Location`). Each later step asks the session how
 * many bytes it has, then sends 8 MB chunks from Storage until its time budget is used, and
 * saves the offset. The session itself is the idempotency mechanism: after a timeout or a
 * crash the next step asks the session again, so a video is never uploaded twice.
 *
 * Not offered: "publish as Short" (no API flag exists), community posts (pilot partners
 * only), native scheduling with `publishAt` (the app schedules itself).
 * Each `videos.insert` uses 1 of the 100 uploads per day the project has by default.
 */

export const youtubeOptionsSchema = z.object({
  title: z.string().min(1),
  privacyStatus: z.enum(["public", "unlisted", "private"]).default("public"),
  categoryId: z.string().regex(/^\d+$/).optional(),
  tags: z.array(z.string().min(1)).default([]),
  /** `status.selfDeclaredMadeForKids`. Left unset when not given, so the channel default applies. */
  madeForKids: z.boolean().optional(),
  notifySubscribers: z.boolean().default(true),
});

const stateSchema = z.object({
  step: z.literal("uploading"),
  sessionUrl: z.string(),
  /** Bytes the session had confirmed when the state was saved. Informational: it is re-read. */
  offset: z.number().int().min(0),
  size: z.number().int().positive(),
});

/** Tag length as YouTube counts it: commas between tags, plus quotes around a tag with a space. */
export function youtubeTagsLength(tags: readonly string[]): number {
  return tags.reduce((total, tag) => total + codePointLength(tag) + (tag.includes(" ") ? 2 : 0), 0) + Math.max(tags.length - 1, 0);
}

export function validateYouTubePost(input: PublishInput): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const videos = input.media.filter((media) => media.kind === "video");
  if (videos.length !== 1 || input.media.length !== 1) {
    issues.push(issue("video_required", "media", "A YouTube post is exactly one video.", { limit: 1 }));
  }
  const video = videos[0];
  if (video) {
    if (!isHttpsUrl(video.url)) issues.push(issue("media_url_not_public", "media[0]", "The media file needs an HTTPS address."));
    if (!video.mimeType.startsWith("video/") && video.mimeType !== "application/octet-stream") {
      issues.push(issue("unsupported_format", "media[0]", "YouTube needs a video file."));
    }
    if (video.sizeBytes <= 0) issues.push(issue("media_empty", "media[0]", "The video file is empty."));
    if (video.sizeBytes > YOUTUBE_LIMITS.maxVideoBytes) {
      issues.push(issue("media_too_large", "media[0]", "YouTube videos can be at most 256 GB.", { limit: YOUTUBE_LIMITS.maxVideoBytes }));
    }
  }

  const options = youtubeOptionsSchema.safeParse(input.options);
  const rawTitle = typeof input.options.title === "string" ? input.options.title : "";
  if (rawTitle.trim().length === 0) {
    issues.push(issue("title_required", "options.title", "YouTube videos need a title."));
  } else {
    if (codePointLength(rawTitle) > YOUTUBE_LIMITS.maxTitleLength) {
      issues.push(issue("title_too_long", "options.title", "YouTube titles can have at most 100 characters.", { limit: YOUTUBE_LIMITS.maxTitleLength }));
    }
    if (/[<>]/.test(rawTitle)) issues.push(issue("title_invalid_characters", "options.title", "YouTube titles cannot contain < or >."));
    if (!options.success) issues.push(issue("invalid_options", "options", "The YouTube options are not valid."));
  }
  if (utf8ByteLength(input.text) > YOUTUBE_LIMITS.maxDescriptionBytes) {
    issues.push(issue("text_too_long", "text", "YouTube descriptions can have at most 5,000 bytes.", { limit: YOUTUBE_LIMITS.maxDescriptionBytes }));
  }
  if (/[<>]/.test(input.text)) issues.push(issue("text_invalid_characters", "text", "YouTube descriptions cannot contain < or >."));
  if (options.success && youtubeTagsLength(options.data.tags) > YOUTUBE_LIMITS.maxTagsLength) {
    issues.push(issue("tags_too_long", "options.tags", "YouTube tags can have at most 500 characters in total.", { limit: YOUTUBE_LIMITS.maxTagsLength }));
  }
  if (input.linkUrl) {
    issues.push(issue("link_not_supported", "linkUrl", "YouTube has no link attachment. Put the link in the description.", { severity: "warning" }));
  }
  return issues;
}

async function openSession(ctx: AdapterContext, input: PublishInput): Promise<PublishStepResult> {
  const options = youtubeOptionsSchema.parse(input.options);
  const video = input.media[0]!;
  const pathTemplate = "/upload/youtube/v3/videos";
  const response = await googleRaw({
    method: "POST",
    url: YOUTUBE_UPLOAD_URL,
    pathTemplate,
    query: { uploadType: "resumable", part: "snippet,status", notifySubscribers: options.notifySubscribers },
    accessToken: ctx.accessToken,
    headers: {
      "X-Upload-Content-Length": String(video.sizeBytes),
      "X-Upload-Content-Type": video.mimeType.startsWith("video/") ? video.mimeType : "application/octet-stream",
    },
    body: {
      type: "json",
      value: {
        snippet: {
          title: options.title,
          description: input.text,
          ...(options.tags.length > 0 ? { tags: options.tags } : {}),
          ...(options.categoryId ? { categoryId: options.categoryId } : {}),
        },
        status: {
          privacyStatus: options.privacyStatus,
          ...(options.madeForKids === undefined ? {} : { selfDeclaredMadeForKids: options.madeForKids }),
        },
      },
    },
    now: ctx.now,
  });
  const location = response.headers.get("location");
  if (!location) throw unexpectedResponseError("youtube", pathTemplate, response.status);
  const sessionUrl = assertPlatformUrl("youtube", location, YOUTUBE_UPLOAD_HOSTS);
  return {
    kind: "continue",
    state: { step: "uploading", sessionUrl, offset: 0, size: video.sizeBytes },
    retryAfterSeconds: 0,
  };
}

type SessionAnswer =
  | { kind: "complete"; videoId: string }
  | { kind: "incomplete"; offset: number }
  | { kind: "expired" };

const SESSION_TEMPLATE = "/upload/youtube/v3/videos?upload_id={session}";

function readSessionAnswer(response: SocialResponse, ctx: AdapterContext): SessionAnswer {
  if (response.status === 200 || response.status === 201) {
    const video = youtubeVideoSchema.safeParse(response.json);
    // Google stored the video but the answer is unreadable: it exists, so never upload again.
    if (!video.success) throw unexpectedResponseError("youtube", SESSION_TEMPLATE, response.status, { outcomeUnknown: true });
    return { kind: "complete", videoId: video.data.id };
  }
  if (response.status === 308) {
    // `Range: bytes=0-N` = N+1 bytes stored. No header = nothing stored yet.
    const match = /bytes=0-(\d+)/.exec(response.headers.get("range") ?? "");
    return { kind: "incomplete", offset: match?.[1] ? Number(match[1]) + 1 : 0 };
  }
  // "404 Not Found": the session has expired and the upload must start again.
  if (response.status === 404) return { kind: "expired" };
  throw googleErrorFromResponse(response, { pathTemplate: SESSION_TEMPLATE, now: ctx.now });
}

/** Sends bytes (or, without bytes, asks how much the session has) to the upload session. */
async function putToSession(
  ctx: AdapterContext,
  sessionUrl: string,
  size: number,
  chunk: { start: number; bytes: Uint8Array } | null,
): Promise<SessionAnswer> {
  const response = await socialFetch({
    platform: "youtube",
    method: "PUT",
    url: assertPlatformUrl("youtube", sessionUrl, YOUTUBE_UPLOAD_HOSTS),
    pathTemplate: SESSION_TEMPLATE,
    accessToken: ctx.accessToken,
    headers: {
      "Content-Range": chunk
        ? `bytes ${chunk.start}-${chunk.start + chunk.bytes.length - 1}/${size}`
        : `bytes */${size}`,
    },
    body: chunk ? { type: "bytes", value: chunk.bytes, contentType: "application/octet-stream" } : undefined,
    timeoutMs: UPLOAD_TIMEOUT_MS,
    now: ctx.now,
  });
  return readSessionAnswer(response, ctx);
}

function done(videoId: string): PublishStepResult {
  return { kind: "done", externalPostId: videoId, externalPostUrl: youtubeVideoUrl(videoId) };
}

export async function publishToYouTube(
  ctx: AdapterContext,
  input: PublishInput,
  rawState: PublishState | null,
): Promise<PublishStepResult> {
  if (rawState === null) return openSession(ctx, input);

  const parsed = stateSchema.safeParse(rawState);
  if (!parsed.success) {
    throw new SocialApiError({
      category: "validation",
      platform: "youtube",
      code: "invalid_publish_state",
      message: "The saved publishing progress for this post cannot be read.",
    });
  }
  const { sessionUrl, size } = parsed.data;
  const video = input.media[0]!;

  // Always ask the session first: the saved offset may be behind what Google already has,
  // and the upload may even have completed in a step whose answer was lost.
  let answer = await putToSession(ctx, sessionUrl, size, null);
  const startedAt = Date.now();
  while (answer.kind === "incomplete") {
    if (Date.now() - startedAt >= YOUTUBE_UPLOAD.stepBudgetMs) {
      return { kind: "continue", state: { step: "uploading", sessionUrl, offset: answer.offset, size }, retryAfterSeconds: 0 };
    }
    const start = answer.offset;
    const end = Math.min(start + YOUTUBE_UPLOAD.chunkBytes, size) - 1;
    const bytes = await fetchMediaBytes("youtube", video.url, { start, end });
    if (bytes.length !== end - start + 1) {
      throw new SocialApiError({
        category: "media",
        platform: "youtube",
        code: "media_size_mismatch",
        message: "The video file in storage does not match its recorded size.",
      });
    }
    answer = await putToSession(ctx, sessionUrl, size, { start, bytes });
  }
  if (answer.kind === "expired") return openSession(ctx, input);
  return done(answer.videoId);
}

/**
 * Verification after an unknown outcome: the saved upload session knows whether the video
 * was created. Without a saved session there is nothing reliable to match on.
 */
export async function findRecentYouTubeVideo(
  ctx: AdapterContext,
  fingerprint: PostFingerprint,
): Promise<ExternalPost | null> {
  const state = fingerprint.state === null ? null : stateSchema.safeParse(fingerprint.state);
  if (!state?.success) return null;
  const answer = await putToSession(ctx, state.data.sessionUrl, state.data.size, null);
  if (answer.kind !== "complete") return null;
  return { externalPostId: answer.videoId, externalPostUrl: youtubeVideoUrl(answer.videoId), publishedAt: null };
}
