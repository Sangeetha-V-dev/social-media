// @vitest-environment node
import { createHmac } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { logger } from "@/lib/logger";

import { SocialApiError } from "../errors";
import { runPublishStep } from "../publish-outcome";
import {
  FAKE_ACCESS_TOKEN,
  fakeContext,
  fakeImage,
  fakePost,
  fakeTokenSet,
  fakeVideo,
  jsonResponse,
  loadFixture,
  queueFetch,
  timeoutError,
  installSocialTestEnv,
} from "../testing/test-env";

import { FACEBOOK_LIMITS, FACEBOOK_SCOPES } from "./constants";
import { checkFacebookPageToken, facebookAdapter, verifyFacebookWebhookChallenge } from "./index";
import { validateFacebookPost } from "./publish";
import { subscribeFacebookPageWebhooks } from "./webhooks";

installSocialTestEnv();

const fixture = (name: string) => loadFixture("facebook", name);
const PAGE = "100000000000001";
const POST = `${PAGE}_200000000000001`;
const ctx = fakeContext({ platform: "facebook", externalAccountId: PAGE });
const codes = (input: Parameters<typeof validateFacebookPost>[0]) =>
  validateFacebookPost(input)
    .filter((item) => item.severity === "error")
    .map((item) => item.code);
const form = (body: unknown) => Object.fromEntries(new URLSearchParams(String(body)));

beforeEach(() => {
  vi.spyOn(logger, "warn").mockImplementation(() => undefined);
  vi.spyOn(logger, "debug").mockImplementation(() => undefined);
});

describe("facebook oauth", () => {
  it("builds the authorize URL with state and the documented permissions, without PKCE", () => {
    const url = new URL(
      facebookAdapter.getAuthorizationUrl({ state: "STATE123", redirectUri: "https://app.example.test/api/social/facebook/callback", codeChallenge: "ignored" }),
    );
    expect(`${url.origin}${url.pathname}`).toBe("https://www.facebook.com/v27.0/dialog/oauth");
    expect(url.searchParams.get("client_id")).toBe("1000000000000001");
    expect(url.searchParams.get("state")).toBe("STATE123");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("redirect_uri")).toBe("https://app.example.test/api/social/facebook/callback");
    expect(url.searchParams.get("scope")?.split(",")).toEqual([...FACEBOOK_SCOPES]);
    expect(FACEBOOK_SCOPES).toContain("pages_read_user_content");
    expect(url.searchParams.has("code_challenge")).toBe(false);
    expect(url.toString()).not.toContain("fake-meta-app-secret");
  });

  it("exchanges the code, upgrades to a long-lived token and reads the granted permissions", async () => {
    const { calls } = queueFetch(
      jsonResponse({ access_token: "FAKE-FB-SHORT-TOKEN", token_type: "bearer", expires_in: 3600 }),
      jsonResponse(fixture("oauth-token")),
      jsonResponse(fixture("me-permissions")),
    );
    const before = Date.now();
    const tokens = await facebookAdapter.exchangeCode({ code: "FAKE-CODE", redirectUri: "https://app.example.test/cb" });

    expect(calls[0]!.url.pathname).toBe("/v27.0/oauth/access_token");
    expect(calls[0]!.url.searchParams.get("code")).toBe("FAKE-CODE");
    expect(calls[0]!.url.searchParams.get("client_secret")).toBe("fake-meta-app-secret");
    expect(calls[1]!.url.searchParams.get("grant_type")).toBe("fb_exchange_token");
    expect(calls[1]!.url.searchParams.get("fb_exchange_token")).toBe("FAKE-FB-SHORT-TOKEN");
    expect(calls[2]!.url.pathname).toBe("/v27.0/me/permissions");
    expect(calls[2]!.headers.get("authorization")).toBe("Bearer FAKE-FB-USER-TOKEN-0001");

    expect(tokens.accessToken.reveal()).toBe("FAKE-FB-USER-TOKEN-0001");
    expect(tokens.refreshToken).toBeNull();
    // Only granted permissions count; `pages_messaging` was declined.
    expect(tokens.scopes).toEqual(["pages_show_list", "pages_manage_posts", "pages_read_engagement"]);
    expect(tokens.accessTokenExpiresAt!.getTime()).toBeGreaterThanOrEqual(before + 5183944 * 1000);
    expect(JSON.stringify(tokens)).not.toContain("FAKE-FB-USER-TOKEN-0001");
  });

  it("maps a refused code to a validation error without leaking the secret", async () => {
    queueFetch(jsonResponse({ error: { message: "This authorization code has been used.", type: "OAuthException", code: 100 } }, 400));
    const error = await facebookAdapter.exchangeCode({ code: "USED", redirectUri: "https://app.example.test/cb" }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SocialApiError);
    expect(error).toMatchObject({ category: "validation", code: "100", httpStatus: 400, platform: "facebook" });
    expect(JSON.stringify(error)).not.toContain("fake-meta-app-secret");
  });

  it("lists Pages with their own tokens and flags Pages the person cannot post to", async () => {
    const { calls } = queueFetch(jsonResponse({ id: "5000000000000001" }), jsonResponse(fixture("me-accounts")));
    const pages = await facebookAdapter.listConnectableAccounts(fakeTokenSet({ scopes: ["pages_manage_posts"] }));
    expect(calls).toHaveLength(2);
    expect(calls[0]!.url.pathname).toBe("/v27.0/me");
    expect(calls[0]!.url.searchParams.get("fields")).toBe("id");
    expect(calls[1]!.url.pathname).toBe("/v27.0/me/accounts");
    // Every Page carries the login's app-scoped id: a data-deletion request is matched by it.
    expect(pages.map((page) => page.metadata.metaUserId)).toEqual(["5000000000000001", "5000000000000001"]);
    expect(pages).toHaveLength(2);
    expect(pages[0]).toMatchObject({
      externalAccountId: PAGE,
      accountType: "page",
      displayName: "Fake Bakery (test page)",
      avatarUrl: "https://cdn.example.test/fake-page-1.jpg",
      unavailableReason: null,
    });
    expect(pages[0]!.tokens?.accessToken.reveal()).toBe("FAKE-FB-PAGE-TOKEN-0001");
    expect(pages[0]!.tokens).toMatchObject({ tokenType: "page", accessTokenExpiresAt: null, scopes: ["pages_manage_posts"] });
    expect(pages[1]!.unavailableReason).toMatch(/permission/);
    expect(JSON.stringify(pages)).not.toContain("FAKE-FB-PAGE-TOKEN");
  });

  it("still lists the Pages, without a login id, when /me cannot be read", async () => {
    queueFetch(jsonResponse({ error: { message: "Temporarily unavailable", code: 2 } }, 500), jsonResponse(fixture("me-accounts")));
    const pages = await facebookAdapter.listConnectableAccounts(fakeTokenSet());
    expect(pages).toHaveLength(2);
    expect(pages[0]!.metadata).not.toHaveProperty("metaUserId");
  });

  it("checks a Page token with one cheap read and reports a revoked token as an auth error", async () => {
    const { calls } = queueFetch(jsonResponse({ id: PAGE }));
    await expect(checkFacebookPageToken(ctx)).resolves.toBeUndefined();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.method).toBe("GET");
    expect(calls[0]!.url.pathname).toBe(`/v27.0/${PAGE}`);
    expect(calls[0]!.url.searchParams.get("fields")).toBe("id");

    queueFetch(jsonResponse({ error: { message: "Error validating access token.", type: "OAuthException", code: 190 } }, 400));
    await expect(checkFacebookPageToken(ctx)).rejects.toMatchObject({ category: "auth", code: "190" });

    queueFetch(timeoutError());
    const network = await checkFacebookPageToken(ctx).catch((error: unknown) => error);
    expect(network).toBeInstanceOf(SocialApiError);
    expect((network as SocialApiError).category).not.toBe("auth");
  });
});

describe("facebook validation", () => {
  it("checks the text length at the boundary", () => {
    expect(codes(fakePost({ text: "x".repeat(FACEBOOK_LIMITS.maxTextLength) }))).toEqual([]);
    expect(codes(fakePost({ text: "x".repeat(FACEBOOK_LIMITS.maxTextLength + 1) }))).toEqual(["text_too_long"]);
    expect(codes(fakePost({ text: "  " }))).toEqual(["empty_post"]);
    expect(codes(fakePost({ text: "", linkUrl: "https://example.test/a" }))).toEqual([]);
  });

  it("checks media count, size, type and mixing", () => {
    const photos = (count: number) => Array.from({ length: count }, () => fakeImage());
    expect(codes(fakePost({ media: photos(10) }))).toEqual([]);
    expect(codes(fakePost({ media: photos(11) }))).toEqual(["too_many_media"]);
    expect(codes(fakePost({ media: [fakeImage({ sizeBytes: FACEBOOK_LIMITS.maxPhotoBytes })] }))).toEqual([]);
    expect(codes(fakePost({ media: [fakeImage({ sizeBytes: FACEBOOK_LIMITS.maxPhotoBytes + 1 })] }))).toEqual(["media_too_large"]);
    expect(codes(fakePost({ media: [fakeImage({ mimeType: "image/webp" })] }))).toEqual(["unsupported_format"]);
    expect(codes(fakePost({ media: [fakeImage(), fakeVideo()] }))).toEqual(["mixed_media"]);
    expect(codes(fakePost({ media: [fakeVideo(), fakeVideo()] }))).toEqual(["too_many_videos"]);
    expect(codes(fakePost({ media: [fakeImage({ url: "http://insecure.example.test/a.jpg" })] }))).toEqual(["media_url_not_public"]);
    expect(codes(fakePost({ media: [fakeImage({ kind: "document", mimeType: "application/pdf" })] }))).toContain("unsupported_media");
    expect(validateFacebookPost(fakePost({ media: [fakeImage()], linkUrl: "https://example.test" }))).toEqual([
      expect.objectContaining({ code: "link_ignored", severity: "warning" }),
    ]);
  });

  it("checks Reel duration, aspect ratio and resolution at the boundaries", () => {
    const reel = (video: Parameters<typeof fakeVideo>[0]) => fakePost({ options: { format: "reel" }, media: [fakeVideo(video)] });
    expect(codes(reel({ durationMs: 3_000 }))).toEqual([]);
    expect(codes(reel({ durationMs: 2_999 }))).toEqual(["duration_out_of_range"]);
    expect(codes(reel({ durationMs: 90_000 }))).toEqual([]);
    expect(codes(reel({ durationMs: 90_001 }))).toEqual(["duration_out_of_range"]);
    expect(codes(reel({ width: 1080, height: 1080 }))).toEqual(["aspect_ratio"]);
    expect(codes(reel({ width: 540, height: 960 }))).toEqual([]);
    expect(codes(reel({ width: 360, height: 640 }))).toEqual(["resolution_too_low"]);
    expect(codes(fakePost({ options: { format: "reel" }, media: [fakeImage()] }))).toEqual(["reel_needs_one_video"]);
    expect(validateFacebookPost(reel({ durationMs: null }))).toEqual([expect.objectContaining({ code: "media_details_unknown", severity: "warning" })]);
    expect(codes(fakePost({ options: { format: "story" } }))).toEqual(["invalid_options"]);
  });
});

describe("facebook publish", () => {
  it("publishes a text post with a link and returns its permalink", async () => {
    const { calls } = queueFetch(
      jsonResponse(fixture("post-created")),
      jsonResponse({ permalink_url: `https://www.facebook.com/${PAGE}/posts/200000000000001`, id: POST }),
    );
    const result = await facebookAdapter.publish(ctx, fakePost({ linkUrl: "https://example.test/news" }), null);
    expect(result).toEqual({ kind: "done", externalPostId: POST, externalPostUrl: `https://www.facebook.com/${PAGE}/posts/200000000000001` });
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.url.toString()).toBe(`https://graph.facebook.com/v27.0/${PAGE}/feed`);
    expect(calls[0]!.headers.get("authorization")).toBe(`Bearer ${FAKE_ACCESS_TOKEN}`);
    expect(form(calls[0]!.body)).toEqual({ message: "Hello from a test", link: "https://example.test/news" });
  });

  it("still reports success when the permalink lookup fails", async () => {
    queueFetch(jsonResponse(fixture("post-created")), jsonResponse(fixture("error-rate-limit"), 400));
    expect(await facebookAdapter.publish(ctx, fakePost(), null)).toEqual({ kind: "done", externalPostId: POST, externalPostUrl: null });
  });

  it("publishes one photo with `caption`", async () => {
    const { calls } = queueFetch(jsonResponse(fixture("photo-created")), jsonResponse({}));
    const result = await facebookAdapter.publish(ctx, fakePost({ media: [fakeImage()] }), null);
    expect(result).toMatchObject({ kind: "done", externalPostId: POST });
    expect(calls[0]!.url.pathname).toBe(`/v27.0/${PAGE}/photos`);
    expect(form(calls[0]!.body)).toEqual({ url: fakeImage().url, published: "true", caption: "Hello from a test" });
  });

  it("publishes several photos in two steps without uploading twice", async () => {
    const { calls } = queueFetch(jsonResponse({ id: "301" }), jsonResponse({ id: "302" }));
    const input = fakePost({ media: [fakeImage(), fakeImage()] });
    const first = await facebookAdapter.publish(ctx, input, null);
    expect(first).toEqual({ kind: "continue", state: { step: "photos_uploaded", photoIds: ["301", "302"] }, retryAfterSeconds: 0 });
    expect(form(calls[0]!.body)).toEqual({ url: fakeImage().url, published: "false" });

    const second = queueFetch(jsonResponse(fixture("post-created")), jsonResponse({}));
    if (first.kind !== "continue") throw new Error("expected continue");
    const result = await facebookAdapter.publish(ctx, input, first.state);
    expect(result).toMatchObject({ kind: "done", externalPostId: POST });
    expect(second.calls).toHaveLength(2);
    expect(form(second.calls[0]!.body)).toEqual({
      message: "Hello from a test",
      "attached_media[0]": '{"media_fbid":"301"}',
      "attached_media[1]": '{"media_fbid":"302"}',
    });
  });

  it("publishes a video through the video host", async () => {
    const { calls } = queueFetch(jsonResponse({ id: "401" }), jsonResponse({ permalink_url: "/100000000000001/videos/401/" }));
    const result = await facebookAdapter.publish(ctx, fakePost({ media: [fakeVideo()], options: { title: "Clip" } }), null);
    expect(result).toEqual({ kind: "done", externalPostId: "401", externalPostUrl: "https://www.facebook.com/100000000000001/videos/401/" });
    expect(calls[0]!.url.toString()).toBe(`https://graph-video.facebook.com/v27.0/${PAGE}/videos`);
    expect(form(calls[0]!.body)).toEqual({ file_url: fakeVideo().url, description: "Hello from a test", title: "Clip" });
  });

  it("publishes a Reel: start and upload, finish, then poll until published", async () => {
    const input = fakePost({ media: [fakeVideo()], options: { format: "reel" } });
    const start = queueFetch(jsonResponse(fixture("reel-start")), jsonResponse({ success: true }));
    const first = await facebookAdapter.publish(ctx, input, null);
    expect(first).toEqual({ kind: "continue", state: { step: "reel_uploaded", videoId: "400000000000001" }, retryAfterSeconds: 0 });
    expect(form(start.calls[0]!.body)).toEqual({ upload_phase: "start" });
    expect(start.calls[1]!.url.host).toBe("rupload.facebook.com");
    expect(start.calls[1]!.headers.get("authorization")).toBe(`OAuth ${FAKE_ACCESS_TOKEN}`);
    expect(start.calls[1]!.headers.get("file_url")).toBe(fakeVideo().url);

    const finish = queueFetch(jsonResponse({ success: true }));
    const second = await facebookAdapter.publish(ctx, input, { step: "reel_uploaded", videoId: "400000000000001" });
    expect(second).toEqual({ kind: "continue", state: { step: "reel_publishing", videoId: "400000000000001", polls: 0 }, retryAfterSeconds: 30 });
    expect(form(finish.calls[0]!.body)).toEqual({ upload_phase: "finish", video_id: "400000000000001", video_state: "PUBLISHED", description: "Hello from a test" });

    queueFetch(jsonResponse(fixture("reel-status-processing")));
    expect(await facebookAdapter.publish(ctx, input, { step: "reel_publishing", videoId: "400000000000001", polls: 0 })).toEqual({
      kind: "continue",
      state: { step: "reel_publishing", videoId: "400000000000001", polls: 1 },
      retryAfterSeconds: 30,
    });

    queueFetch(jsonResponse(fixture("reel-status-published")));
    expect(await facebookAdapter.publish(ctx, input, { step: "reel_publishing", videoId: "400000000000001", polls: 1 })).toEqual({
      kind: "done",
      externalPostId: "400000000000001",
      externalPostUrl: "https://www.facebook.com/reel/400000000000001/",
    });
  });

  it("refuses an upload address on an unexpected host and a broken saved state", async () => {
    queueFetch(jsonResponse({ video_id: "1", upload_url: "https://evil.example.test/upload" }));
    await expect(
      facebookAdapter.publish(ctx, fakePost({ media: [fakeVideo()], options: { format: "reel" } }), null),
    ).rejects.toMatchObject({ code: "unexpected_upload_host" });
    await expect(facebookAdapter.publish(ctx, fakePost(), { step: "nonsense" })).rejects.toMatchObject({ code: "invalid_publish_state" });
  });

  it("gives up on a Reel that fails or never finishes processing", async () => {
    const input = fakePost({ media: [fakeVideo()], options: { format: "reel" } });
    queueFetch(jsonResponse({ status: { video_status: "error", processing_phase: { status: "error", error: { message: "Unsupported codec" } } } }));
    await expect(facebookAdapter.publish(ctx, input, { step: "reel_publishing", videoId: "1", polls: 0 })).rejects.toMatchObject({
      category: "media",
      code: "reel_processing_failed",
      message: "Unsupported codec",
    });
    queueFetch(jsonResponse(fixture("reel-status-processing")));
    await expect(facebookAdapter.publish(ctx, input, { step: "reel_publishing", videoId: "1", polls: 19 })).rejects.toMatchObject({
      category: "media",
      code: "reel_processing_timeout",
    });
  });

  it("maps platform failures to the scheduler's outcome kinds", async () => {
    const now = ctx.now!();

    queueFetch(jsonResponse(fixture("error-invalid-parameter"), 400));
    const invalid = await runPublishStep(facebookAdapter, ctx, fakePost(), null);
    expect(invalid).toMatchObject({ kind: "permanent", error: { category: "validation", code: "100", httpStatus: 400, message: "The link could not be used." } });

    queueFetch(jsonResponse(fixture("error-token-expired"), 401));
    expect(await runPublishStep(facebookAdapter, ctx, fakePost(), null)).toMatchObject({
      kind: "permanent",
      error: { category: "auth", code: "190/463", needsReauth: true },
    });

    queueFetch(jsonResponse(fixture("error-permission"), 403));
    expect(await runPublishStep(facebookAdapter, ctx, fakePost(), null)).toMatchObject({ kind: "permanent", error: { category: "auth", code: "200" } });

    queueFetch(
      jsonResponse(fixture("error-rate-limit"), 429, {
        "x-business-use-case-usage": JSON.stringify({ [PAGE]: [{ type: "pages", call_count: 100, total_cputime: 5, total_time: 5, estimated_time_to_regain_access: 30 }] }),
      }),
    );
    const limited = await runPublishStep(facebookAdapter, ctx, fakePost(), null);
    expect(limited).toMatchObject({ kind: "retryable", error: { category: "rate_limit", code: "80001" } });
    if (limited.kind !== "retryable") throw new Error("expected retryable");
    expect(limited.retryAt).toEqual(new Date(now.getTime() + 30 * 60_000));

    queueFetch(new Response("Too many requests", { status: 429, headers: { "retry-after": "120" } }));
    const plain = await runPublishStep(facebookAdapter, ctx, fakePost(), null);
    expect(plain).toMatchObject({ kind: "retryable", error: { category: "rate_limit" }, retryAt: new Date(now.getTime() + 120_000) });

    queueFetch(jsonResponse({ error: { message: "An unknown error occurred", code: 1 } }, 500));
    expect(await runPublishStep(facebookAdapter, ctx, fakePost(), null)).toMatchObject({
      kind: "retryable",
      error: { category: "platform", httpStatus: 500, outcomeUnknown: false },
    });
  });

  it("reports an unknown outcome when the publish request gets no answer, and never retries it blindly", async () => {
    queueFetch(timeoutError());
    const timedOut = await runPublishStep(facebookAdapter, ctx, fakePost(), null);
    expect(timedOut).toMatchObject({ kind: "unknown_outcome", error: { category: "network", code: "timeout", outcomeUnknown: true } });

    queueFetch(new Response("<html>gateway timeout</html>", { status: 504 }));
    expect((await runPublishStep(facebookAdapter, ctx, fakePost(), null)).kind).toBe("unknown_outcome");

    // A 2xx whose body cannot be read is also unknown: the post probably exists.
    queueFetch(new Response("not json", { status: 200 }));
    expect((await runPublishStep(facebookAdapter, ctx, fakePost(), null)).kind).toBe("unknown_outcome");

    // A timeout BEFORE the publishing request (uploading an unpublished photo) is an ordinary retry.
    queueFetch(timeoutError());
    expect(await runPublishStep(facebookAdapter, ctx, fakePost({ media: [fakeImage(), fakeImage()] }), null)).toMatchObject({
      kind: "retryable",
      error: { category: "network", outcomeUnknown: false },
    });
  });

  it("finds a post created by an unanswered request", async () => {
    const fingerprint = { text: "Hello from a test", title: null, notBefore: new Date("2026-11-29T12:00:00Z"), state: null };
    const { calls } = queueFetch(jsonResponse(fixture("published-posts")));
    expect(await facebookAdapter.findRecentPost!(ctx, fingerprint)).toEqual({
      externalPostId: POST,
      externalPostUrl: `https://www.facebook.com/${PAGE}/posts/200000000000001`,
      publishedAt: new Date("2026-11-29T12:00:05Z"),
    });
    expect(calls[0]!.url.pathname).toBe(`/v27.0/${PAGE}/published_posts`);

    // Same text but created before the job was sent: not a match.
    queueFetch(jsonResponse(fixture("published-posts")));
    expect(await facebookAdapter.findRecentPost!(ctx, { ...fingerprint, notBefore: new Date("2026-11-29T12:01:00Z") })).toBeNull();
    // No text to match on: no platform call, the person decides.
    expect(await facebookAdapter.findRecentPost!(ctx, { ...fingerprint, text: " " })).toBeNull();

    queueFetch(jsonResponse(fixture("reel-status-published")));
    expect(
      await facebookAdapter.findRecentPost!(ctx, { ...fingerprint, state: { step: "reel_uploaded", videoId: "400000000000001" } }),
    ).toMatchObject({ externalPostId: "400000000000001" });
    queueFetch(jsonResponse(fixture("reel-status-processing")));
    expect(await facebookAdapter.findRecentPost!(ctx, { ...fingerprint, state: { step: "reel_uploaded", videoId: "400000000000001" } })).toBeNull();
  });
});

describe("facebook comments, messages and insights", () => {
  it("maps comments from the fixture and skips items without the requested fields", async () => {
    const { calls } = queueFetch(jsonResponse(fixture("comments")));
    const page = await facebookAdapter.fetchComments!(ctx, { cursor: null, since: null, externalPostId: POST });
    expect(calls[0]!.url.pathname).toBe(`/v27.0/${POST}/comments`);
    expect(calls[0]!.url.searchParams.get("filter")).toBe("stream");
    expect(page.nextCursor).toBe("FAKE_AFTER");
    expect(page.items).toHaveLength(2);
    expect(page.items[0]).toEqual({
      externalCommentId: `${POST}_500000000000001`,
      externalPostId: POST,
      externalParentId: null,
      authorExternalId: "600000000000001",
      authorName: "Test Person One",
      authorAvatarUrl: null,
      body: "Lovely! Do you deliver?",
      isHidden: false,
      isOwn: false,
      platformCreatedAt: new Date("2026-11-29T12:10:00Z"),
    });
    expect(page.items[1]).toMatchObject({ isOwn: true, externalParentId: `${POST}_500000000000001` });

    queueFetch(jsonResponse(fixture("comments")));
    const newer = await facebookAdapter.fetchComments!(ctx, { cursor: "C1", since: new Date("2026-11-29T12:15:00Z"), externalPostId: POST });
    expect(newer.items.map((item) => item.body)).toEqual(["Yes, we do."]);
    await expect(facebookAdapter.fetchComments!(ctx, { cursor: null, since: null })).rejects.toMatchObject({ code: "post_id_required" });
  });

  it("replies to, hides and deletes a comment", async () => {
    const { calls } = queueFetch(jsonResponse({ id: "c_new" }), jsonResponse({ success: true }), jsonResponse({ success: true }));
    expect(await facebookAdapter.replyToComment!(ctx, { externalCommentId: "c1", externalPostId: POST, text: "Thanks!" })).toEqual({ externalId: "c_new", url: null });
    await facebookAdapter.setCommentHidden!(ctx, "c1", true);
    await facebookAdapter.deleteComment!(ctx, "c1");
    expect(calls.map((call) => `${call.method} ${call.url.pathname}`)).toEqual(["POST /v27.0/c1/comments", "POST /v27.0/c1", "DELETE /v27.0/c1"]);
    expect(form(calls[0]!.body)).toEqual({ message: "Thanks!" });
    expect(form(calls[1]!.body)).toEqual({ is_hidden: "true" });
  });

  it("reads conversations, fetching only messages newer than the cursor", async () => {
    const { calls } = queueFetch(jsonResponse(fixture("conversations")), jsonResponse(fixture("message")));
    const page = await facebookAdapter.fetchConversations!(ctx, { cursor: null, since: new Date("2026-11-29T00:00:00Z") });
    expect(calls).toHaveLength(2);
    expect(calls[0]!.url.searchParams.get("platform")).toBe("messenger");
    expect(page.items).toEqual([
      {
        externalConversationId: "t_fake_conversation_0001",
        participantExternalId: "600000000000001",
        participantName: "Test Person One",
        participantAvatarUrl: null,
        lastMessageAt: new Date("2026-11-29T11:00:00Z"),
        messages: [
          {
            externalMessageId: "m_fake_message_0002",
            direction: "inbound",
            messageType: "text",
            body: "Are you open on Sunday?",
            attachments: [],
            senderExternalId: "600000000000001",
            platformCreatedAt: new Date("2026-11-29T11:00:00Z"),
          },
        ],
      },
    ]);
    // Nothing changed since the cursor: no message calls and no further pages.
    queueFetch(jsonResponse(fixture("conversations")));
    expect(await facebookAdapter.fetchConversations!(ctx, { cursor: null, since: new Date("2026-11-29T11:00:00Z") })).toEqual({ items: [], nextCursor: null });
  });

  it("sends a message inside the window and refuses outside it without calling Meta", async () => {
    const { calls } = queueFetch(jsonResponse(fixture("message-sent")));
    const inWindow = { recipientExternalId: "600000000000001", text: "We are open 9 to 5.", lastInboundAt: new Date("2026-11-29T11:00:00Z") };
    expect(await facebookAdapter.sendMessage!(ctx, inWindow)).toEqual({ externalId: "m_fake_message_0003", url: null });
    expect(JSON.parse(String(calls[0]!.body))).toEqual({ recipient: { id: "600000000000001" }, messaging_type: "RESPONSE", message: { text: "We are open 9 to 5." } });

    queueFetch();
    await expect(facebookAdapter.sendMessage!(ctx, { ...inWindow, lastInboundAt: new Date("2026-11-28T11:59:59Z") })).rejects.toMatchObject({
      category: "validation",
      code: "outside_reply_window",
    });
    queueFetch(timeoutError());
    await expect(facebookAdapter.sendMessage!(ctx, inWindow)).rejects.toMatchObject({ outcomeUnknown: true });
  });

  it("maps Page insights per day and never requests deprecated metrics", async () => {
    const { calls } = queueFetch(jsonResponse(fixture("page-insights")));
    const rows = await facebookAdapter.fetchAccountMetrics!(ctx, { since: new Date("2026-11-27T00:00:00Z"), until: new Date("2026-11-29T00:00:00Z") });
    const metric = calls[0]!.url.searchParams.get("metric")!;
    expect(metric).not.toMatch(/impressions|page_fans|engaged_users/);
    expect(rows).toEqual([
      { date: "2026-11-27", impressions: null, views: 120, reach: 80, likes: null, commentsCount: null, shares: null, saves: null, clicks: null, followers: 1000, raw: { page_media_view: 120, page_total_media_view_unique: 80, page_follows: 1000 } },
      expect.objectContaining({ date: "2026-11-28", views: 150, reach: 95, followers: 1004, impressions: null }),
    ]);
    await expect(
      facebookAdapter.fetchAccountMetrics!(ctx, { since: new Date("2026-01-01T00:00:00Z"), until: new Date("2026-11-29T00:00:00Z") }),
    ).rejects.toMatchObject({ code: "invalid_range" });
  });

  it("maps post insights and leaves out a post whose insights cannot be read", async () => {
    queueFetch(jsonResponse(fixture("post-insights")), jsonResponse(fixture("error-invalid-parameter"), 400));
    const rows = await facebookAdapter.fetchPostMetrics!(ctx, [POST, "gone"]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ externalPostId: POST, views: 340, reach: 210, clicks: 12, likes: 24, impressions: null, shares: null, capturedAt: ctx.now!() });

    queueFetch(jsonResponse(fixture("error-token-expired"), 401));
    await expect(facebookAdapter.fetchPostMetrics!(ctx, [POST])).rejects.toMatchObject({ category: "auth" });
  });
});

describe("facebook webhooks", () => {
  const sign = (body: string, secret = "fake-meta-app-secret") => `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

  it("accepts a correctly signed body and rejects a tampered one", () => {
    const body = JSON.stringify(fixture("webhook-feed-comment"));
    expect(facebookAdapter.verifyWebhook!(body, new Headers({ "X-Hub-Signature-256": sign(body) }))).toBe(true);
    expect(facebookAdapter.verifyWebhook!(body.replace("gluten", "sugar"), new Headers({ "X-Hub-Signature-256": sign(body) }))).toBe(false);
    expect(facebookAdapter.verifyWebhook!(body, new Headers({ "X-Hub-Signature-256": sign(body, "wrong-secret") }))).toBe(false);
    expect(facebookAdapter.verifyWebhook!(body, new Headers())).toBe(false);
  });

  it("rejects everything when the app secret is not configured", async () => {
    vi.stubEnv("META_APP_SECRET", "");
    (await import("@/config/env")).resetEnvCache();
    const body = "{}";
    expect(facebookAdapter.verifyWebhook!(body, new Headers({ "X-Hub-Signature-256": sign(body, "") }))).toBe(false);
  });

  it("answers the verification handshake", () => {
    const params = new URLSearchParams({ "hub.mode": "subscribe", "hub.verify_token": "fake-verify-token", "hub.challenge": "42" });
    expect(verifyFacebookWebhookChallenge(params)).toBe("42");
    params.set("hub.verify_token", "nope");
    expect(verifyFacebookWebhookChallenge(params)).toBeNull();
  });

  it("parses comment events and ignores other feed items", () => {
    const events = facebookAdapter.parseWebhook!(JSON.stringify(fixture("webhook-feed-comment")));
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      type: "comment",
      action: "created",
      externalAccountId: PAGE,
      externalCommentId: `${POST}_500000000000004`,
      dedupeKey: `facebook:comment:${POST}_500000000000004:created:1795953590`,
      comment: { externalPostId: POST, externalParentId: null, body: "Is this gluten free? é", authorName: "Test Person One", isOwn: false },
    });
    expect(events[1]).toMatchObject({ type: "comment", action: "deleted", comment: null, externalCommentId: `${POST}_500000000000005` });
  });

  it("parses Messenger messages and echoes, skipping read receipts", () => {
    const events = facebookAdapter.parseWebhook!(JSON.stringify(fixture("webhook-message")));
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      type: "message",
      action: "received",
      participantExternalId: "600000000000001",
      dedupeKey: "facebook:message:m_fake_mid_0001",
      message: { direction: "inbound", body: "Hello!", messageType: "text" },
    });
    expect(events[1]).toMatchObject({ action: "echo", participantExternalId: "600000000000001", message: { direction: "outbound" } });
  });

  it("returns no events for bodies it does not understand", () => {
    expect(facebookAdapter.parseWebhook!("not json")).toEqual([]);
    expect(facebookAdapter.parseWebhook!('{"object":"instagram","entry":[]}')).toEqual([]);
    expect(facebookAdapter.parseWebhook!('{"object":"page"}')).toEqual([]);
  });

  it("subscribes a Page to the webhook fields", async () => {
    const { calls } = queueFetch(jsonResponse({ success: "true" }));
    await subscribeFacebookPageWebhooks(ctx);
    expect(calls[0]!.url.pathname).toBe(`/v27.0/${PAGE}/subscribed_apps`);
    expect(form(calls[0]!.body)).toEqual({ subscribed_fields: "feed,messages,message_echoes" });
  });
});
