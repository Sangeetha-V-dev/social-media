import "server-only";

import { z } from "zod";

import { SocialApiError } from "../errors";
import { UPLOAD_TIMEOUT_MS, assertPlatformUrl, fetchMediaBytes, socialFetch } from "../http";
import type {
  AdapterContext,
  PublishInput,
  PublishMedia,
  PublishState,
  PublishStepResult,
  ValidationIssue,
} from "../types";
import { codePointLength, isHttpsUrl, issue } from "../validation";

import { linkedinCall, linkedinErrorFromResponse, linkedinRaw } from "./client";
import { LINKEDIN_LIMITS, LINKEDIN_UPLOAD_HOSTS, linkedinPostUrl } from "./constants";
import { linkedinImageUploadSchema } from "./mappers";

/**
 * LinkedIn posts through the versioned Posts API and Images API (checked 2026-11-29):
 * https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api
 * https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/images-api
 *
 * UNVERIFIED — check on a real self-serve app before launch: the Posts API permission table
 * lists `w_member_social`, but the self-serve "Share on LinkedIn" product page still documents
 * only the legacy `/v2/ugcPosts` + `/v2/assets` endpoints. If a self-serve token is refused on
 * `/rest/posts`, this file must switch to the UGC endpoints.
 *
 * Other facts this code follows:
 * - Only `lifecycleState: PUBLISHED` is accepted (no native scheduling).
 * - A token with only `w_member_social` cannot GET `/rest/images`, so the image status is not
 *   polled; the post is created right after the upload.
 * - The Posts API does not read link previews: an article post needs its title from the app.
 * - A member's own posts cannot be listed (`r_member_social` is closed), so there is no
 *   `findRecentPost`: an unknown outcome always goes to the person.
 *
 * Not built: video (Videos API, multi-part upload), documents, polls.
 */

export const linkedinOptionsSchema = z.object({
  visibility: z.enum(["PUBLIC", "CONNECTIONS"]).default("PUBLIC"),
  /** Required for a link post: LinkedIn does not fetch the page title itself. */
  articleTitle: z.string().min(1).max(400).optional(),
  articleDescription: z.string().max(4000).optional(),
});

const stateSchema = z.object({
  step: z.literal("images_uploaded"),
  imageUrns: z.array(z.string().regex(/^urn:li:image:/)).min(1),
});

/**
 * "little" text format: the reserved characters `| { } @ [ ] ( ) < > # \ * _ ~` must be
 * escaped with a backslash. A `#` that starts a hashtag is kept so hashtags still work.
 */
export function escapeLinkedInText(text: string): string {
  return text.replace(/[|{}@[\]()<>#\\*_~]/g, (char, offset: number) => {
    if (char === "#" && /^#[\p{L}\p{N}_]/u.test(text.slice(offset, offset + 2))) return char;
    return `\\${char}`;
  });
}

export function validateLinkedInPost(input: PublishInput): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const options = linkedinOptionsSchema.safeParse(input.options);
  if (!options.success) return [issue("invalid_options", "options", "The LinkedIn options are not valid.")];

  if (codePointLength(input.text) > LINKEDIN_LIMITS.maxTextLength) {
    issues.push(issue("text_too_long", "text", "LinkedIn posts can have at most 3,000 characters.", { limit: LINKEDIN_LIMITS.maxTextLength }));
  }
  if (input.text.trim().length === 0 && input.media.length === 0 && !input.linkUrl) {
    issues.push(issue("empty_post", "text", "Add text, a link or an image."));
  }
  if (input.media.some((media) => media.kind === "video")) {
    issues.push(issue("video_not_supported", "media", "Video posts to LinkedIn are not supported yet."));
  }
  if (input.media.some((media) => media.kind === "document")) {
    issues.push(issue("unsupported_media", "media", "Document posts to LinkedIn are not supported yet."));
  }
  if (input.media.length > LINKEDIN_LIMITS.maxImages) {
    issues.push(issue("too_many_media", "media", "A LinkedIn post can have at most 20 images.", { limit: LINKEDIN_LIMITS.maxImages }));
  }
  input.media.forEach((media, index) => {
    const field = `media[${index}]`;
    if (media.kind !== "image" && media.kind !== "gif") return;
    if (!isHttpsUrl(media.url)) issues.push(issue("media_url_not_public", field, "The media file needs an HTTPS address."));
    if (!LINKEDIN_LIMITS.imageMimeTypes.includes(media.mimeType)) {
      issues.push(issue("unsupported_format", field, "LinkedIn images must be JPEG, PNG or GIF."));
    }
    if (media.width !== null && media.height !== null && media.width * media.height >= LINKEDIN_LIMITS.maxImagePixels) {
      issues.push(issue("image_too_many_pixels", field, "LinkedIn images must have fewer than 36,152,320 pixels.", { limit: LINKEDIN_LIMITS.maxImagePixels }));
    }
    if (media.sizeBytes > LINKEDIN_LIMITS.maxImageBytes) {
      issues.push(issue("media_too_large", field, "Images for LinkedIn can be at most 20 MB.", { limit: LINKEDIN_LIMITS.maxImageBytes }));
    }
    if (media.altText && codePointLength(media.altText) > LINKEDIN_LIMITS.maxAltTextLength) {
      issues.push(issue("alt_text_too_long", field, "LinkedIn alt text can have at most 4,086 characters.", { limit: LINKEDIN_LIMITS.maxAltTextLength }));
    }
  });
  if (input.linkUrl) {
    if (!isHttpsUrl(input.linkUrl) && !input.linkUrl.startsWith("http://")) {
      issues.push(issue("invalid_link", "linkUrl", "The link is not a valid web address."));
    }
    if (input.media.length > 0) {
      issues.push(issue("link_ignored", "linkUrl", "LinkedIn shows either images or a link card. Put the link in the text.", { severity: "warning" }));
    } else if (!options.data.articleTitle) {
      issues.push(issue("article_title_required", "options.articleTitle", "LinkedIn does not read link previews through the API. Add a title for the link."));
    }
  }
  return issues;
}

async function uploadImage(ctx: AdapterContext, media: PublishMedia): Promise<string> {
  const init = await linkedinCall(
    {
      method: "POST",
      path: "/rest/images?action=initializeUpload",
      pathTemplate: "/rest/images?action=initializeUpload",
      accessToken: ctx.accessToken,
      json: { initializeUploadRequest: { owner: ctx.externalAccountId } },
      now: ctx.now,
    },
    linkedinImageUploadSchema,
  );
  const bytes = await fetchMediaBytes("linkedin", media.url, null);
  const pathTemplate = "/{image-upload-url}";
  // The documented sample is `curl --upload-file` (an HTTP PUT) with the bearer token.
  const upload = await socialFetch({
    platform: "linkedin",
    method: "PUT",
    url: assertPlatformUrl("linkedin", init.value.uploadUrl, LINKEDIN_UPLOAD_HOSTS),
    pathTemplate,
    accessToken: ctx.accessToken,
    body: { type: "bytes", value: bytes, contentType: "application/octet-stream" },
    timeoutMs: UPLOAD_TIMEOUT_MS,
    now: ctx.now,
  });
  if (!upload.ok) {
    const error = linkedinErrorFromResponse(upload, { pathTemplate });
    throw new SocialApiError({
      category: error.category === "validation" ? "media" : error.category,
      platform: "linkedin",
      code: error.code ?? "image_upload_failed",
      httpStatus: upload.status,
      endpoint: pathTemplate,
      message: "LinkedIn did not accept the image upload.",
    });
  }
  return init.value.image;
}

function buildContent(input: PublishInput, imageUrns: readonly string[]): Record<string, unknown> | undefined {
  const options = linkedinOptionsSchema.parse(input.options);
  if (imageUrns.length === 1) {
    const altText = input.media[0]?.altText;
    return { media: { id: imageUrns[0], ...(altText ? { altText } : {}) } };
  }
  if (imageUrns.length > 1) {
    return {
      multiImage: {
        images: imageUrns.map((id, index) => {
          const altText = input.media[index]?.altText;
          return { id, ...(altText ? { altText } : {}) };
        }),
      },
    };
  }
  if (input.linkUrl && options.articleTitle) {
    return {
      article: {
        source: input.linkUrl,
        title: options.articleTitle,
        ...(options.articleDescription ? { description: options.articleDescription } : {}),
      },
    };
  }
  return undefined;
}

async function createPost(ctx: AdapterContext, input: PublishInput, imageUrns: readonly string[]): Promise<PublishStepResult> {
  const options = linkedinOptionsSchema.parse(input.options);
  const content = buildContent(input, imageUrns);
  const pathTemplate = "/rest/posts";
  const response = await linkedinRaw({
    method: "POST",
    path: "/rest/posts",
    pathTemplate,
    accessToken: ctx.accessToken,
    json: {
      author: ctx.externalAccountId,
      commentary: escapeLinkedInText(input.text),
      visibility: options.visibility,
      distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
      ...(content ? { content } : {}),
      lifecycleState: "PUBLISHED",
      isReshareDisabledByAuthor: false,
    },
    commit: true,
    now: ctx.now,
  });
  // Success is `201` with the post URN in the `x-restli-id` header.
  const urn = response.headers.get("x-restli-id");
  if (!urn || !/^urn:li:(share|ugcPost):/.test(urn)) {
    throw new SocialApiError({
      category: "platform",
      platform: "linkedin",
      code: "unexpected_response",
      httpStatus: response.status,
      endpoint: pathTemplate,
      // LinkedIn accepted the request, so the post probably exists: never retry blindly.
      outcomeUnknown: true,
      message: "LinkedIn accepted the post but did not return its id.",
    });
  }
  return { kind: "done", externalPostId: urn, externalPostUrl: linkedinPostUrl(urn) };
}

export async function publishToLinkedIn(
  ctx: AdapterContext,
  input: PublishInput,
  rawState: PublishState | null,
): Promise<PublishStepResult> {
  if (rawState !== null) {
    const state = stateSchema.safeParse(rawState);
    if (!state.success) {
      throw new SocialApiError({
        category: "validation",
        platform: "linkedin",
        code: "invalid_publish_state",
        message: "The saved publishing progress for this post cannot be read.",
      });
    }
    return createPost(ctx, input, state.data.imageUrns);
  }

  const images = input.media.filter((media) => media.kind === "image" || media.kind === "gif");
  if (images.length === 0) return createPost(ctx, input, []);

  // Step 1: upload every image. The URNs are saved before the post is created, so a retry
  // of the post never uploads again.
  const imageUrns: string[] = [];
  for (const image of images) imageUrns.push(await uploadImage(ctx, image));
  return { kind: "continue", state: { step: "images_uploaded", imageUrns }, retryAfterSeconds: 0 };
}
