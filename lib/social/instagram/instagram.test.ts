// @vitest-environment node
import { createHmac } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { logger } from "@/lib/logger";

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
import { Secret, type Credentials } from "../types";

import { INSTAGRAM_LIMITS, INSTAGRAM_SCOPES } from "./constants";
import { instagramAdapter, subscribeInstagramWebhooks } from "./index";
import { validateInstagramPost } from "./publish";

installSocialTestEnv();

const fixture = (name: string) => loadFixture("instagram", name);
const IG = "17840000000000001";
const MEDIA = "17890000000000001";
const CONTAINER = "17900000000000001";
const ctx = fakeContext({ platform: "instagram", externalAccountId: IG });
const codes = (input: Parameters<typeof validateInstagramPost>[0]) =>
  validateInstagramPost(input)
    .filter((item) => item.severity === "error")
    .map((item) => item.code);
const form = (body: unknown) => Object.fromEntries(new URLSearchParams(String(body)));
const imagePost = (overrides: Parameters<typeof fakePost>[0] = {}) => fakePost({ media: [fakeImage()], ...overrides });

beforeEach(() => {
  vi.spyOn(logger, "warn").mockImplementation(() => undefined);
  vi.spyOn(logger, "debug").mockImplementation(() => undefined);
});

describe("instagram oauth", () => {
  it("builds the authorize URL with state and the business scopes, without PKCE", () => {
    const url = new URL(instagramAdapter.getAuthorizationUrl({ state: "STATE123", redirectUri: "https://app.example.test/cb", codeChallenge: "x" }));
    expect(`${url.origin}${url.pathname}`).toBe("https://www.instagram.com/oauth/authorize");
    expect(url.searchParams.get("client_id")).toBe("2000000000000002");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("state")).toBe("STATE123");
    expect(url.searchParams.get("scope")?.split(",")).toEqual([...INSTAGRAM_SCOPES]);
    expect(url.searchParams.has("code_challenge")).toBe(false);
  });

  it("exchanges the code (stripping `#_`) and upgrades to a 60-day token", async () => {
    const { calls } = queueFetch(jsonResponse(fixture("short-lived-token")), jsonResponse(fixture("long-lived-token")));
    const before = Date.now();
    const tokens = await instagramAdapter.exchangeCode({ code: "FAKE-CODE#_", redirectUri: "https://app.example.test/cb" });

    expect(calls[0]!.url.toString()).toBe("https://api.instagram.com/oauth/access_token");
    expect(form(calls[0]!.body)).toEqual({
      client_id: "2000000000000002",
      client_secret: "fake-instagram-app-secret",
      grant_type: "authorization_code",
      redirect_uri: "https://app.example.test/cb",
      code: "FAKE-CODE",
    });
    // The token endpoints are not versioned.
    expect(calls[1]!.url.pathname).toBe("/access_token");
    expect(calls[1]!.url.searchParams.get("grant_type")).toBe("ig_exchange_token");
    expect(calls[1]!.url.searchParams.get("access_token")).toBe("FAKE-IG-SHORT-TOKEN-0001");

    expect(tokens.accessToken.reveal()).toBe("FAKE-IG-LONG-TOKEN-0001");
    expect(tokens.refreshToken).toBeNull();
    expect(tokens.scopes).toEqual(["instagram_business_basic", "instagram_business_content_publish", "instagram_business_manage_comments"]);
    expect(tokens.accessTokenExpiresAt!.getTime()).toBeGreaterThanOrEqual(before + 5184000 * 1000);
  });

  it("accepts the flat short-lived token shape too", async () => {
    queueFetch(
      jsonResponse({ access_token: "FAKE-IG-SHORT-TOKEN-0002", user_id: "17840000000000001", permissions: ["instagram_business_basic"] }),
      jsonResponse(fixture("long-lived-token")),
    );
    expect((await instagramAdapter.exchangeCode({ code: "C", redirectUri: "https://app.example.test/cb" })).scopes).toEqual(["instagram_business_basic"]);
  });

  it("refreshes with the access token itself and keeps the scopes", async () => {
    const { calls } = queueFetch(jsonResponse({ access_token: "FAKE-IG-LONG-TOKEN-0002", token_type: "bearer", expires_in: 5184000 }));
    const credentials: Credentials = { ...fakeTokenSet({ accessToken: new Secret("FAKE-IG-LONG-TOKEN-0001"), scopes: ["instagram_business_basic"] }), socialAccountId: "a", workspaceId: "w" };
    const tokens = await instagramAdapter.refreshToken!(credentials);
    expect(calls[0]!.url.pathname).toBe("/refresh_access_token");
    expect(calls[0]!.url.searchParams.get("grant_type")).toBe("ig_refresh_token");
    expect(calls[0]!.url.searchParams.get("access_token")).toBe("FAKE-IG-LONG-TOKEN-0001");
    expect(tokens.accessToken.reveal()).toBe("FAKE-IG-LONG-TOKEN-0002");
    expect(tokens.scopes).toEqual(["instagram_business_basic"]);
  });

  it("maps an expired token on refresh to an auth error, and a bad code to validation", async () => {
    const credentials: Credentials = { ...fakeTokenSet(), socialAccountId: "a", workspaceId: "w" };
    queueFetch(jsonResponse(fixture("error-token-expired"), 400));
    await expect(instagramAdapter.refreshToken!(credentials)).rejects.toMatchObject({ category: "auth", code: "190" });
    queueFetch(jsonResponse({ error_type: "OAuthException", code: 400, error_message: "Invalid authorization code" }, 400));
    await expect(instagramAdapter.exchangeCode({ code: "bad", redirectUri: "https://app.example.test/cb" })).rejects.toMatchObject({ category: "validation", httpStatus: 400 });
  });

  it("lists the one professional account from the wrapped /me sample", async () => {
    const { calls } = queueFetch(jsonResponse(fixture("me")));
    const accounts = await instagramAdapter.listConnectableAccounts(fakeTokenSet());
    expect(calls[0]!.url.pathname).toBe("/v27.0/me");
    expect(accounts).toEqual([
      {
        externalAccountId: IG,
        accountType: "business",
        displayName: "Fake Bakery",
        username: "fake_bakery_test",
        avatarUrl: "https://cdn.example.test/fake-ig-1.jpg",
        profileUrl: "https://www.instagram.com/fake_bakery_test/",
        // The app-scoped id is kept so a Meta data-deletion request can find the account.
        metadata: { accountType: "Business", metaUserId: "9000000000000001" },
        tokens: null,
        unavailableReason: null,
      },
    ]);
    expect(calls[0]!.url.searchParams.get("fields")?.split(",")).toEqual(expect.arrayContaining(["id", "user_id"]));
    queueFetch(jsonResponse({ user_id: "1", username: "creator_test", account_type: "Media_Creator" }));
    const creator = (await instagramAdapter.listConnectableAccounts(fakeTokenSet()))[0];
    expect(creator).toMatchObject({ accountType: "creator", displayName: "creator_test" });
    // No app-scoped id in the answer: nothing is invented.
    expect(creator?.metadata).toEqual({ accountType: "Media_Creator" });
  });
});

describe("instagram validation", () => {
  it("requires media and checks caption, hashtag and mention limits at the boundary", () => {
    expect(codes(fakePost())).toEqual(["media_required"]);
    expect(codes(imagePost({ text: "x".repeat(2200) }))).toEqual([]);
    expect(codes(imagePost({ text: "x".repeat(2201) }))).toEqual(["text_too_long"]);
    const tags = (count: number) => Array.from({ length: count }, (_, index) => `#tag${index}`).join(" ");
    expect(codes(imagePost({ text: tags(30) }))).toEqual([]);
    expect(codes(imagePost({ text: tags(31) }))).toEqual(["too_many_hashtags"]);
    const mentions = (count: number) => Array.from({ length: count }, (_, index) => `@user${index}`).join(" ");
    expect(codes(imagePost({ text: mentions(20) }))).toEqual([]);
    expect(codes(imagePost({ text: mentions(21) }))).toEqual(["too_many_mentions"]);
    expect(validateInstagramPost(imagePost({ linkUrl: "https://example.test" }))).toEqual([
      expect.objectContaining({ code: "link_not_supported", severity: "warning" }),
    ]);
  });

  it("checks image format, size and aspect ratio at the boundaries", () => {
    const image = (overrides: Parameters<typeof fakeImage>[0]) => fakePost({ media: [fakeImage(overrides)] });
    expect(codes(image({ mimeType: "image/png" }))).toEqual(["unsupported_format"]);
    expect(codes(image({ sizeBytes: INSTAGRAM_LIMITS.maxImageBytes }))).toEqual([]);
    expect(codes(image({ sizeBytes: INSTAGRAM_LIMITS.maxImageBytes + 1 }))).toEqual(["media_too_large"]);
    expect(codes(image({ width: 1080, height: 1350 }))).toEqual([]); // 4:5
    expect(codes(image({ width: 1080, height: 1400 }))).toEqual(["aspect_ratio"]);
    expect(codes(image({ width: 1910, height: 1000 }))).toEqual([]); // 1.91:1
    expect(codes(image({ width: 2000, height: 1000 }))).toEqual(["aspect_ratio"]);
    expect(codes(image({ width: null, height: null }))).toEqual([]);
    expect(codes(image({ altText: "a".repeat(1001) }))).toEqual(["alt_text_too_long"]);
    expect(codes(image({ url: "http://insecure.example.test/a.jpg" }))).toEqual(["media_url_not_public"]);
  });

  it("checks carousel size and contents", () => {
    const images = (count: number) => Array.from({ length: count }, () => fakeImage());
    expect(codes(fakePost({ media: images(2) }))).toEqual([]);
    expect(codes(fakePost({ media: images(20) }))).toEqual([]);
    expect(codes(fakePost({ media: images(21) }))).toEqual(["too_many_media"]);
    expect(codes(fakePost({ media: [fakeImage(), fakeVideo()] }))).toEqual(["carousel_video_not_supported"]);
  });

  it("checks Reel and Story video duration and size at the boundaries", () => {
    const reel = (overrides: Parameters<typeof fakeVideo>[0]) => fakePost({ media: [fakeVideo(overrides)] });
    expect(codes(reel({ durationMs: 3_000 }))).toEqual([]);
    expect(codes(reel({ durationMs: 2_999 }))).toEqual(["duration_out_of_range"]);
    expect(codes(reel({ durationMs: 15 * 60_000 }))).toEqual([]);
    expect(codes(reel({ durationMs: 15 * 60_000 + 1 }))).toEqual(["duration_out_of_range"]);
    expect(codes(reel({ sizeBytes: INSTAGRAM_LIMITS.maxReelBytes }))).toEqual([]);
    expect(codes(reel({ sizeBytes: INSTAGRAM_LIMITS.maxReelBytes + 1 }))).toEqual(["media_too_large"]);
    expect(codes(reel({ mimeType: "video/webm" }))).toEqual(["unsupported_format"]);
    expect(codes(fakePost({ media: [fakeImage()], options: { mediaType: "reel" } }))).toEqual(["reel_needs_one_video"]);

    const story = (overrides: Parameters<typeof fakeVideo>[0]) => fakePost({ text: "", media: [fakeVideo(overrides)], options: { mediaType: "story" } });
    expect(codes(story({ durationMs: 60_000 }))).toEqual([]);
    expect(codes(story({ durationMs: 60_001 }))).toEqual(["duration_out_of_range"]);
    expect(codes(story({ sizeBytes: INSTAGRAM_LIMITS.maxStoryVideoBytes + 1 }))).toEqual(["media_too_large"]);
    expect(codes(fakePost({ media: [fakeImage(), fakeImage()], options: { mediaType: "story" } }))).toEqual(["story_needs_one_media"]);
    expect(codes(fakePost({ media: [fakeImage()], options: { mediaType: "igtv" } }))).toEqual(["invalid_options"]);
  });
});

describe("instagram publish", () => {
  it("publishes an image: limit check and container, then status and publish", async () => {
    const input = imagePost({ media: [fakeImage({ altText: "A loaf of bread" })] });
    const first = queueFetch(jsonResponse(fixture("publishing-limit")), jsonResponse(fixture("container-created")));
    const started = await instagramAdapter.publish(ctx, input, null);
    expect(started).toEqual({ kind: "continue", state: { step: "container", containerId: CONTAINER, polls: 0 }, retryAfterSeconds: 0 });
    expect(first.calls[0]!.url.pathname).toBe(`/v27.0/${IG}/content_publishing_limit`);
    expect(first.calls[1]!.url.toString()).toBe(`https://graph.instagram.com/v27.0/${IG}/media`);
    expect(first.calls[1]!.headers.get("authorization")).toBe(`Bearer ${FAKE_ACCESS_TOKEN}`);
    expect(form(first.calls[1]!.body)).toEqual({ image_url: fakeImage().url, alt_text: "A loaf of bread", caption: "Hello from a test" });

    const second = queueFetch(jsonResponse(fixture("container-finished")), jsonResponse(fixture("media-published")), jsonResponse(fixture("media")));
    const result = await instagramAdapter.publish(ctx, input, { step: "container", containerId: CONTAINER, polls: 0 });
    expect(result).toEqual({ kind: "done", externalPostId: MEDIA, externalPostUrl: "https://www.instagram.com/p/FAKEshortcode1/" });
    expect(second.calls[1]!.url.pathname).toBe(`/v27.0/${IG}/media_publish`);
    expect(form(second.calls[1]!.body)).toEqual({ creation_id: CONTAINER });
  });

  it("creates a Reel container and waits while Instagram processes the video", async () => {
    const input = fakePost({ media: [fakeVideo()], options: { shareToFeed: true } });
    const first = queueFetch(jsonResponse(fixture("publishing-limit")), jsonResponse(fixture("container-created")));
    expect(await instagramAdapter.publish(ctx, input, null)).toEqual({
      kind: "continue",
      state: { step: "container", containerId: CONTAINER, polls: 0 },
      retryAfterSeconds: 60,
    });
    expect(form(first.calls[1]!.body)).toEqual({ media_type: "REELS", video_url: fakeVideo().url, caption: "Hello from a test", share_to_feed: "true" });

    const poll = queueFetch(jsonResponse(fixture("container-in-progress")));
    expect(await instagramAdapter.publish(ctx, input, { step: "container", containerId: CONTAINER, polls: 0 })).toEqual({
      kind: "continue",
      state: { step: "container", containerId: CONTAINER, polls: 1 },
      retryAfterSeconds: 60,
    });
    // Still processing: nothing was published.
    expect(poll.calls).toHaveLength(1);
  });

  it("creates a Story container without a caption", async () => {
    const { calls } = queueFetch(jsonResponse(fixture("publishing-limit")), jsonResponse(fixture("container-created")));
    await instagramAdapter.publish(ctx, fakePost({ media: [fakeImage()], options: { mediaType: "story" } }), null);
    expect(form(calls[1]!.body)).toEqual({ media_type: "STORIES", image_url: fakeImage().url });
  });

  it("publishes a carousel: children, parent container, publish", async () => {
    const input = fakePost({ media: [fakeImage(), fakeImage()] });
    const children = queueFetch(jsonResponse(fixture("publishing-limit")), jsonResponse({ id: "child1" }), jsonResponse({ id: "child2" }));
    expect(await instagramAdapter.publish(ctx, input, null)).toEqual({
      kind: "continue",
      state: { step: "children", childIds: ["child1", "child2"] },
      retryAfterSeconds: 0,
    });
    expect(form(children.calls[1]!.body)).toEqual({ image_url: fakeImage().url, is_carousel_item: "true" });

    const parent = queueFetch(jsonResponse(fixture("container-created")));
    expect(await instagramAdapter.publish(ctx, input, { step: "children", childIds: ["child1", "child2"] })).toEqual({
      kind: "continue",
      state: { step: "container", containerId: CONTAINER, polls: 0 },
      retryAfterSeconds: 0,
    });
    expect(form(parent.calls[0]!.body)).toEqual({ media_type: "CAROUSEL", children: "child1,child2", caption: "Hello from a test" });
  });

  it("does not start when the publishing limit read from Instagram is used up", async () => {
    const { calls } = queueFetch(jsonResponse({ data: [{ quota_usage: 50, config: { quota_total: 50, quota_duration: 86400 } }] }));
    const outcome = await runPublishStep(instagramAdapter, ctx, imagePost(), null);
    expect(outcome).toMatchObject({ kind: "retryable", error: { category: "rate_limit", code: "publishing_limit_reached", retryAfterSeconds: 3600 } });
    expect(calls).toHaveLength(1);
  });

  it("fails on a container error, an expired container and a processing time-out", async () => {
    const state = { step: "container", containerId: CONTAINER, polls: 0 };
    queueFetch(jsonResponse(fixture("container-error")));
    await expect(instagramAdapter.publish(ctx, imagePost(), state)).rejects.toMatchObject({ category: "media", code: "container_error" });
    queueFetch(jsonResponse({ status_code: "EXPIRED" }));
    await expect(instagramAdapter.publish(ctx, imagePost(), state)).rejects.toMatchObject({ category: "media", code: "container_expired" });
    queueFetch(jsonResponse(fixture("container-in-progress")));
    await expect(instagramAdapter.publish(ctx, imagePost(), { ...state, polls: 14 })).rejects.toMatchObject({
      category: "media",
      code: "container_processing_timeout",
    });
    await expect(instagramAdapter.publish(ctx, imagePost(), { step: "other" })).rejects.toMatchObject({ code: "invalid_publish_state" });
  });

  it("maps platform failures to the scheduler's outcome kinds", async () => {
    const state = { step: "container", containerId: CONTAINER, polls: 0 };
    const finished = () => jsonResponse(fixture("container-finished"));

    queueFetch(finished(), jsonResponse({ error: { message: "Invalid parameter", code: 100, type: "OAuthException" } }, 400));
    expect(await runPublishStep(instagramAdapter, ctx, imagePost(), state)).toMatchObject({ kind: "permanent", error: { category: "validation", httpStatus: 400 } });

    queueFetch(jsonResponse(fixture("error-token-expired"), 401));
    expect(await runPublishStep(instagramAdapter, ctx, imagePost(), state)).toMatchObject({ kind: "permanent", error: { category: "auth", code: "190" } });

    queueFetch(finished(), jsonResponse({ error: { message: "Too many calls", code: 80002 } }, 429, { "retry-after": "300" }));
    expect(await runPublishStep(instagramAdapter, ctx, imagePost(), state)).toMatchObject({
      kind: "retryable",
      error: { category: "rate_limit", code: "80002" },
      retryAt: new Date(ctx.now!().getTime() + 300_000),
    });

    queueFetch(finished(), jsonResponse({ error: { message: "Service temporarily unavailable", code: 2 } }, 503));
    expect(await runPublishStep(instagramAdapter, ctx, imagePost(), state)).toMatchObject({ kind: "retryable", error: { category: "platform", httpStatus: 503 } });

    queueFetch(jsonResponse(fixture("publishing-limit")), jsonResponse({ error: { message: "Media download failed", code: 9004, error_subcode: 2207052 } }, 400));
    expect(await runPublishStep(instagramAdapter, ctx, imagePost(), null)).toMatchObject({ kind: "retryable", error: { category: "media", code: "9004/2207052" } });
  });

  it("reports an unknown outcome when media_publish gets no answer", async () => {
    const state = { step: "container", containerId: CONTAINER, polls: 0 };
    queueFetch(jsonResponse(fixture("container-finished")), timeoutError());
    expect(await runPublishStep(instagramAdapter, ctx, imagePost(), state)).toMatchObject({
      kind: "unknown_outcome",
      error: { category: "network", outcomeUnknown: true, endpoint: "/{ig-id}/media_publish" },
    });

    // On the next run the container says PUBLISHED: still unknown (never a second publish).
    const again = queueFetch(jsonResponse({ status_code: "PUBLISHED" }));
    expect(await runPublishStep(instagramAdapter, ctx, imagePost(), state)).toMatchObject({
      kind: "unknown_outcome",
      error: { code: "container_already_published" },
    });
    expect(again.calls).toHaveLength(1);

    // A timeout while only CREATING the container is an ordinary retry.
    queueFetch(jsonResponse(fixture("publishing-limit")), timeoutError());
    expect((await runPublishStep(instagramAdapter, ctx, imagePost(), null)).kind).toBe("retryable");
  });

  it("finds a post created by an unanswered publish by caption and time", async () => {
    const fingerprint = { text: "Hello from a test", title: null, notBefore: new Date("2026-11-29T12:00:00Z"), state: null };
    queueFetch(jsonResponse(fixture("media-list")));
    expect(await instagramAdapter.findRecentPost!(ctx, fingerprint)).toEqual({
      externalPostId: MEDIA,
      externalPostUrl: "https://www.instagram.com/p/FAKEshortcode1/",
      publishedAt: new Date("2026-11-29T12:00:10Z"),
    });
    queueFetch(jsonResponse(fixture("media-list")));
    expect(await instagramAdapter.findRecentPost!(ctx, { ...fingerprint, text: "Something else" })).toBeNull();
    expect(await instagramAdapter.findRecentPost!(ctx, { ...fingerprint, text: "" })).toBeNull();
  });
});

describe("instagram comments, messages and insights", () => {
  it("maps comments and their replies from the fixture", async () => {
    const { calls } = queueFetch(jsonResponse(fixture("comments")));
    const page = await instagramAdapter.fetchComments!(ctx, { cursor: null, since: null, externalPostId: MEDIA });
    expect(calls[0]!.url.pathname).toBe(`/v27.0/${MEDIA}/comments`);
    expect(page.nextCursor).toBeNull();
    expect(page.items.map((item) => [item.externalCommentId, item.externalParentId, item.authorName, item.isHidden, item.isOwn])).toEqual([
      ["17950000000000001", null, "test_person_one", false, false],
      ["17950000000000002", "17950000000000001", "fake_bakery_test", false, true],
      ["17950000000000003", null, "test_person_two", true, false],
    ]);
    expect(page.items[0]).toMatchObject({ body: "So pretty!", externalPostId: MEDIA, platformCreatedAt: new Date("2026-11-29T12:30:00Z") });
    await expect(instagramAdapter.fetchComments!(ctx, { cursor: null, since: null })).rejects.toMatchObject({ code: "post_id_required" });
  });

  it("replies to, hides and deletes a comment", async () => {
    const { calls } = queueFetch(jsonResponse({ id: "r1" }), jsonResponse({ success: true }), jsonResponse({ success: true }));
    expect(await instagramAdapter.replyToComment!(ctx, { externalCommentId: "c1", externalPostId: MEDIA, text: "Thanks!" })).toEqual({ externalId: "r1", url: null });
    await instagramAdapter.setCommentHidden!(ctx, "c1", false);
    await instagramAdapter.deleteComment!(ctx, "c1");
    expect(calls.map((call) => `${call.method} ${call.url.pathname}`)).toEqual(["POST /v27.0/c1/replies", "POST /v27.0/c1", "DELETE /v27.0/c1"]);
    expect(form(calls[0]!.body)).toEqual({ message: "Thanks!" });
    expect(form(calls[1]!.body)).toEqual({ hide: "false" });
  });

  it("sends a direct message without Messenger's messaging_type and enforces the byte limit", async () => {
    const { calls } = queueFetch(jsonResponse({ recipient_id: "8000000000000001", message_id: "ig_mid_1" }));
    const input = { recipientExternalId: "8000000000000001", text: "Hello!", lastInboundAt: new Date("2026-11-29T11:00:00Z") };
    expect(await instagramAdapter.sendMessage!(ctx, input)).toEqual({ externalId: "ig_mid_1", url: null });
    expect(calls[0]!.url.pathname).toBe(`/v27.0/${IG}/messages`);
    expect(JSON.parse(String(calls[0]!.body))).toEqual({ recipient: { id: "8000000000000001" }, message: { text: "Hello!" } });
    await expect(instagramAdapter.sendMessage!(ctx, { ...input, text: "é".repeat(501) })).rejects.toMatchObject({ code: "message_too_long" });
  });

  it("reads account insights one day at a time; impressions stay null and followers only for today", async () => {
    const { calls } = queueFetch(jsonResponse(fixture("account-insights")), jsonResponse({ data: [] }), jsonResponse({ followers_count: 1234 }));
    const rows = await instagramAdapter.fetchAccountMetrics!(ctx, { since: new Date("2026-11-28T00:00:00Z"), until: new Date("2026-11-30T00:00:00Z") });
    expect(calls).toHaveLength(3);
    expect(calls[0]!.url.searchParams.get("metric_type")).toBe("total_value");
    expect(calls[0]!.url.searchParams.get("metric")).not.toContain("impressions");
    expect(Number(calls[0]!.url.searchParams.get("until")) - Number(calls[0]!.url.searchParams.get("since"))).toBe(86400);
    expect(rows[0]).toMatchObject({ date: "2026-11-28", reach: 420, views: 900, likes: 35, commentsCount: 4, saves: 6, shares: 2, impressions: null, followers: null });
    expect(rows[0]!.raw.accounts_engaged).toBe(40);
    // A day Instagram returned nothing for: every metric is "not available", not zero.
    expect(rows[1]).toMatchObject({ date: "2026-11-29", reach: null, views: null, likes: null, followers: 1234 });
    await expect(
      instagramAdapter.fetchAccountMetrics!(ctx, { since: new Date("2026-09-01T00:00:00Z"), until: new Date("2026-11-29T00:00:00Z") }),
    ).rejects.toMatchObject({ code: "invalid_range" });
  });

  it("reads media insights, falls back to the Story metric set and skips unreadable posts", async () => {
    const invalid = () => jsonResponse({ error: { message: "(#100) metric not supported", code: 100 } }, 400);
    const { calls } = queueFetch(
      jsonResponse(fixture("media-insights")),
      invalid(),
      jsonResponse({ data: [{ name: "reach", values: [{ value: 55 }] }, { name: "replies", values: [{ value: 2 }] }] }),
      invalid(),
      invalid(),
    );
    const rows = await instagramAdapter.fetchPostMetrics!(ctx, [MEDIA, "story1", "gone"]);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ externalPostId: MEDIA, reach: 300, views: 512, likes: 44, commentsCount: 5, saves: 7, shares: 3, impressions: null });
    expect(rows[1]).toMatchObject({ externalPostId: "story1", reach: 55, likes: null, raw: { reach: 55, replies: 2 } });
    expect(calls[2]!.url.searchParams.get("metric")).toContain("replies");
  });
});

describe("instagram webhooks", () => {
  const sign = (body: string, secret: string) => `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

  it("accepts a body signed with the Instagram or the Meta app secret and rejects tampering", () => {
    const body = JSON.stringify(fixture("webhook-comment"));
    expect(instagramAdapter.verifyWebhook!(body, new Headers({ "x-hub-signature-256": sign(body, "fake-instagram-app-secret") }))).toBe(true);
    expect(instagramAdapter.verifyWebhook!(body, new Headers({ "x-hub-signature-256": sign(body, "fake-meta-app-secret") }))).toBe(true);
    expect(instagramAdapter.verifyWebhook!(body, new Headers({ "x-hub-signature-256": sign(body, "another-secret") }))).toBe(false);
    expect(instagramAdapter.verifyWebhook!(`${body} `, new Headers({ "x-hub-signature-256": sign(body, "fake-instagram-app-secret") }))).toBe(false);
    expect(instagramAdapter.verifyWebhook!(body, new Headers())).toBe(false);
  });

  it("parses a comment event in the entry-level and the changes[] form", () => {
    const expected = {
      type: "comment",
      action: "created",
      externalAccountId: IG,
      externalCommentId: "17950000000000004",
      dedupeKey: "instagram:comment:17950000000000004:created",
      comment: expect.objectContaining({ externalPostId: MEDIA, body: "Where is your shop?", authorName: "test_person_one", externalParentId: null }),
    };
    const entryLevel = fixture("webhook-comment") as { entry: { id: string; time: number; field: string; value: unknown }[] };
    expect(instagramAdapter.parseWebhook!(JSON.stringify(entryLevel))).toEqual([expect.objectContaining(expected)]);
    const entry = entryLevel.entry[0]!;
    const nested = { object: "instagram", entry: [{ id: entry.id, time: entry.time, changes: [{ field: entry.field, value: entry.value }] }] };
    expect(instagramAdapter.parseWebhook!(JSON.stringify(nested))).toEqual([expect.objectContaining(expected)]);
  });

  it("parses a message with an attachment and ignores unknown bodies", () => {
    const events = instagramAdapter.parseWebhook!(JSON.stringify(fixture("webhook-message")));
    expect(events).toEqual([
      expect.objectContaining({
        type: "message",
        action: "received",
        participantExternalId: "8000000000000001",
        message: expect.objectContaining({ messageType: "image", body: null, attachments: [{ type: "image", url: "https://cdn.example.test/fake-attachment.jpg" }] }),
      }),
    ]);
    expect(instagramAdapter.parseWebhook!("<xml/>")).toEqual([]);
    expect(instagramAdapter.parseWebhook!('{"object":"page","entry":[]}')).toEqual([]);
  });

  it("subscribes the account to the webhook fields", async () => {
    const { calls } = queueFetch(jsonResponse({ success: true }));
    await subscribeInstagramWebhooks(ctx);
    expect(calls[0]!.url.pathname).toBe(`/v27.0/${IG}/subscribed_apps`);
    expect(calls[0]!.url.searchParams.get("subscribed_fields")).toBe("comments,messages");
  });
});
