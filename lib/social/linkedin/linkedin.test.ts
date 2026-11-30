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

import { parseLinkedInCommentUrn } from "./comments";
import { LINKEDIN_LIMITS } from "./constants";
import { buildLinkedInChallengeResponse, linkedinAdapter } from "./index";
import { escapeLinkedInText, validateLinkedInPost } from "./publish";

installSocialTestEnv();

const fixture = (name: string) => loadFixture("linkedin", name);
const MEMBER = "urn:li:person:fakeMember01";
const ORG = "urn:li:organization:1000001";
const SHARE = "urn:li:share:7000000000000000001";
const IMAGE = "urn:li:image:FAKE0000000000000001";
const ctx = fakeContext({ platform: "linkedin", externalAccountId: MEMBER, grantedScopes: ["openid", "profile", "w_member_social"] });
const orgCtx = fakeContext({ platform: "linkedin", externalAccountId: ORG, grantedScopes: ["rw_organization_admin"] });
const codes = (input: Parameters<typeof validateLinkedInPost>[0]) =>
  validateLinkedInPost(input)
    .filter((item) => item.severity === "error")
    .map((item) => item.code);
const created = (urn = SHARE) => new Response(null, { status: 201, headers: { "x-restli-id": urn } });
const json = (body: unknown) => JSON.parse(String(body)) as Record<string, unknown>;

beforeEach(() => {
  vi.spyOn(logger, "warn").mockImplementation(() => undefined);
  vi.spyOn(logger, "debug").mockImplementation(() => undefined);
});

describe("linkedin oauth", () => {
  it("builds the authorize URL with state and the self-serve scopes, without PKCE", () => {
    const url = new URL(linkedinAdapter.getAuthorizationUrl({ state: "STATE123", redirectUri: "https://app.example.test/cb", codeChallenge: "x" }));
    expect(`${url.origin}${url.pathname}`).toBe("https://www.linkedin.com/oauth/v2/authorization");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("client_id")).toBe("fake-linkedin-client-id");
    expect(url.searchParams.get("state")).toBe("STATE123");
    expect(url.searchParams.get("scope")).toBe("openid profile w_member_social");
    expect(url.searchParams.has("code_challenge")).toBe(false);
  });

  it("exchanges the code for a 60-day token without a refresh token", async () => {
    const { calls } = queueFetch(jsonResponse(fixture("token")));
    const before = Date.now();
    const tokens = await linkedinAdapter.exchangeCode({ code: "FAKE-CODE", redirectUri: "https://app.example.test/cb" });
    expect(calls[0]!.url.toString()).toBe("https://www.linkedin.com/oauth/v2/accessToken");
    expect(Object.fromEntries(new URLSearchParams(String(calls[0]!.body)))).toEqual({
      grant_type: "authorization_code",
      code: "FAKE-CODE",
      redirect_uri: "https://app.example.test/cb",
      client_id: "fake-linkedin-client-id",
      client_secret: "fake-linkedin-client-secret",
    });
    expect(tokens.accessToken.reveal()).toBe("FAKE-LI-ACCESS-TOKEN-0001");
    expect(tokens.refreshToken).toBeNull();
    expect(tokens.scopes).toEqual(["openid", "profile", "w_member_social"]);
    expect(tokens.accessTokenExpiresAt!.getTime()).toBeGreaterThanOrEqual(before + 5184000 * 1000);
  });

  it("refreshes only when a refresh token exists (partners)", async () => {
    const without: Credentials = { ...fakeTokenSet(), socialAccountId: "a", workspaceId: "w" };
    await expect(linkedinAdapter.refreshToken!(without)).rejects.toMatchObject({ category: "auth", code: "no_refresh_token" });

    const { calls } = queueFetch(jsonResponse(fixture("token-partner")));
    const tokens = await linkedinAdapter.refreshToken!({ ...without, refreshToken: new Secret("FAKE-LI-REFRESH-TOKEN-0001") });
    expect(new URLSearchParams(String(calls[0]!.body)).get("grant_type")).toBe("refresh_token");
    expect(new URLSearchParams(String(calls[0]!.body)).get("refresh_token")).toBe("FAKE-LI-REFRESH-TOKEN-0001");
    expect(tokens.accessToken.reveal()).toBe("FAKE-LI-ACCESS-TOKEN-0002");
    expect(tokens.refreshToken?.reveal()).toBe("FAKE-LI-REFRESH-TOKEN-0001");
    expect(tokens.refreshTokenExpiresAt).not.toBeNull();
  });

  it("maps a refused grant to an auth error", async () => {
    queueFetch(jsonResponse(fixture("error-invalid-grant"), 400));
    const error = await linkedinAdapter
      .refreshToken!({ ...fakeTokenSet({ refreshToken: new Secret("FAKE-OLD") }), socialAccountId: "a", workspaceId: "w" })
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ category: "auth", code: "invalid_request", httpStatus: 400 });
    expect(JSON.stringify(error)).not.toContain("fake-linkedin-client-secret");
  });

  it("lists the member profile from /v2/userinfo", async () => {
    const { calls } = queueFetch(jsonResponse(fixture("userinfo")));
    const accounts = await linkedinAdapter.listConnectableAccounts(fakeTokenSet());
    expect(calls[0]!.url.toString()).toBe("https://api.linkedin.com/v2/userinfo");
    expect(calls[0]!.headers.get("authorization")).toBe(`Bearer ${FAKE_ACCESS_TOKEN}`);
    // `/v2/` endpoints are not versioned.
    expect(calls[0]!.headers.has("linkedin-version")).toBe(false);
    expect(accounts).toEqual([
      {
        externalAccountId: MEMBER,
        accountType: "profile",
        displayName: "Test Member",
        username: null,
        avatarUrl: "https://cdn.example.test/fake-li-1.jpg",
        profileUrl: null,
        metadata: {},
        tokens: null,
        unavailableReason: null,
      },
    ]);
  });
});

describe("linkedin validation", () => {
  it("checks the text length at the boundary", () => {
    expect(codes(fakePost({ text: "x".repeat(3000) }))).toEqual([]);
    expect(codes(fakePost({ text: "x".repeat(3001) }))).toEqual(["text_too_long"]);
    expect(codes(fakePost({ text: "" }))).toEqual(["empty_post"]);
  });

  it("checks image count, pixels, format and size at the boundaries", () => {
    const images = (count: number) => Array.from({ length: count }, () => fakeImage());
    expect(codes(fakePost({ media: images(20) }))).toEqual([]);
    expect(codes(fakePost({ media: images(21) }))).toEqual(["too_many_media"]);
    expect(codes(fakePost({ media: [fakeImage({ width: 6000, height: 6000 })] }))).toEqual([]); // 36,000,000 pixels
    expect(codes(fakePost({ media: [fakeImage({ width: 6013, height: 6013 })] }))).toEqual(["image_too_many_pixels"]);
    expect(codes(fakePost({ media: [fakeImage({ mimeType: "image/webp" })] }))).toEqual(["unsupported_format"]);
    expect(codes(fakePost({ media: [fakeImage({ sizeBytes: LINKEDIN_LIMITS.maxImageBytes + 1 })] }))).toEqual(["media_too_large"]);
    expect(codes(fakePost({ media: [fakeImage({ altText: "a".repeat(4087) })] }))).toEqual(["alt_text_too_long"]);
    expect(codes(fakePost({ media: [fakeVideo()] }))).toEqual(["video_not_supported"]);
  });

  it("requires a title for a link post", () => {
    expect(codes(fakePost({ linkUrl: "https://example.test/a" }))).toEqual(["article_title_required"]);
    expect(codes(fakePost({ linkUrl: "https://example.test/a", options: { articleTitle: "News" } }))).toEqual([]);
    expect(codes(fakePost({ linkUrl: "ftp://example.test/a", options: { articleTitle: "News" } }))).toEqual(["invalid_link"]);
    expect(codes(fakePost({ options: { visibility: "EVERYONE" } }))).toEqual(["invalid_options"]);
  });

  it("escapes the reserved characters of LinkedIn's text format but keeps hashtags", () => {
    expect(escapeLinkedInText("Sale (50%) *now* @you [a] {b} <c> a_b ~x | \\ #launch # 1")).toBe(
      "Sale \\(50%\\) \\*now\\* \\@you \\[a\\] \\{b\\} \\<c\\> a\\_b \\~x \\| \\\\ #launch \\# 1",
    );
  });
});

describe("linkedin publish", () => {
  it("publishes a text post with the version headers and returns the post URN", async () => {
    const { calls } = queueFetch(created());
    const result = await linkedinAdapter.publish(ctx, fakePost({ text: "Hello (world) #news" }), null);
    expect(result).toEqual({ kind: "done", externalPostId: SHARE, externalPostUrl: `https://www.linkedin.com/feed/update/${SHARE}/` });
    const call = calls[0]!;
    expect(call.url.toString()).toBe("https://api.linkedin.com/rest/posts");
    expect(call.headers.get("linkedin-version")).toBe("202611");
    expect(call.headers.get("x-restli-protocol-version")).toBe("2.0.0");
    expect(call.headers.get("authorization")).toBe(`Bearer ${FAKE_ACCESS_TOKEN}`);
    expect(json(call.body)).toEqual({
      author: MEMBER,
      commentary: "Hello \\(world\\) #news",
      visibility: "PUBLIC",
      distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
      lifecycleState: "PUBLISHED",
      isReshareDisabledByAuthor: false,
    });
  });

  it("uses the configured API version", async () => {
    vi.stubEnv("LINKEDIN_API_VERSION", "202610");
    (await import("@/config/env")).resetEnvCache();
    const { calls } = queueFetch(created());
    await linkedinAdapter.publish(ctx, fakePost(), null);
    expect(calls[0]!.headers.get("linkedin-version")).toBe("202610");
  });

  it("publishes an article post with the title supplied by the app", async () => {
    const { calls } = queueFetch(created("urn:li:ugcPost:7000000000000000009"));
    const result = await linkedinAdapter.publish(
      ctx,
      fakePost({ linkUrl: "https://example.test/a", options: { articleTitle: "News", articleDescription: "More", visibility: "CONNECTIONS" } }),
      null,
    );
    expect(result).toMatchObject({ kind: "done", externalPostId: "urn:li:ugcPost:7000000000000000009" });
    expect(json(calls[0]!.body)).toMatchObject({
      visibility: "CONNECTIONS",
      content: { article: { source: "https://example.test/a", title: "News", description: "More" } },
    });
  });

  it("uploads an image, saves its URN, then creates the post in a second step", async () => {
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const input = fakePost({ media: [fakeImage({ altText: "A chart" })] });
    const upload = queueFetch(jsonResponse(fixture("image-initialize-upload")), new Response(bytes, { status: 200 }), new Response(null, { status: 201 }));
    const first = await linkedinAdapter.publish(ctx, input, null);
    expect(first).toEqual({ kind: "continue", state: { step: "images_uploaded", imageUrns: [IMAGE] }, retryAfterSeconds: 0 });

    expect(upload.calls[0]!.url.toString()).toBe("https://api.linkedin.com/rest/images?action=initializeUpload");
    expect(json(upload.calls[0]!.body)).toEqual({ initializeUploadRequest: { owner: MEMBER } });
    // The file is read from storage without our LinkedIn token.
    expect(upload.calls[1]!.url.host).toBe("storage.example.test");
    expect(upload.calls[1]!.headers.has("authorization")).toBe(false);
    expect(upload.calls[2]!.method).toBe("PUT");
    expect(upload.calls[2]!.url.host).toBe("www.linkedin.com");
    expect(upload.calls[2]!.headers.get("authorization")).toBe(`Bearer ${FAKE_ACCESS_TOKEN}`);
    expect([...(upload.calls[2]!.body as Uint8Array)]).toEqual([1, 2, 3, 4]);

    const post = queueFetch(created());
    const result = await linkedinAdapter.publish(ctx, input, { step: "images_uploaded", imageUrns: [IMAGE] });
    expect(result).toMatchObject({ kind: "done", externalPostId: SHARE });
    // Resuming does not upload again.
    expect(post.calls).toHaveLength(1);
    expect(json(post.calls[0]!.body).content).toEqual({ media: { id: IMAGE, altText: "A chart" } });
  });

  it("creates a multi-image post from several uploaded images", async () => {
    const { calls } = queueFetch(created());
    await linkedinAdapter.publish(ctx, fakePost({ media: [fakeImage(), fakeImage({ altText: "Second" })] }), {
      step: "images_uploaded",
      imageUrns: [IMAGE, "urn:li:image:FAKE0000000000000002"],
    });
    expect(json(calls[0]!.body).content).toEqual({
      multiImage: { images: [{ id: IMAGE }, { id: "urn:li:image:FAKE0000000000000002", altText: "Second" }] },
    });
  });

  it("refuses an upload address on an unexpected host and reports a rejected upload as a media error", async () => {
    queueFetch(jsonResponse({ value: { uploadUrl: "https://evil.example.test/u", image: IMAGE } }), new Response(new Uint8Array([1]), { status: 200 }));
    await expect(linkedinAdapter.publish(ctx, fakePost({ media: [fakeImage()] }), null)).rejects.toMatchObject({ code: "unexpected_upload_host" });

    queueFetch(jsonResponse(fixture("image-initialize-upload")), new Response(new Uint8Array([1]), { status: 200 }), new Response("bad image", { status: 400 }));
    expect(await runPublishStep(linkedinAdapter, ctx, fakePost({ media: [fakeImage()] }), null)).toMatchObject({
      kind: "retryable",
      error: { category: "media", httpStatus: 400 },
    });
    await expect(linkedinAdapter.publish(ctx, fakePost(), { step: "x" })).rejects.toMatchObject({ code: "invalid_publish_state" });
  });

  it("maps platform failures to the scheduler's outcome kinds", async () => {
    queueFetch(jsonResponse(fixture("error-field-too-long"), 422));
    expect(await runPublishStep(linkedinAdapter, ctx, fakePost(), null)).toMatchObject({
      kind: "permanent",
      error: { category: "validation", code: "FIELD_LENGTH_TOO_LONG", httpStatus: 422 },
    });

    queueFetch(jsonResponse(fixture("error-unauthorized"), 401));
    expect(await runPublishStep(linkedinAdapter, ctx, fakePost(), null)).toMatchObject({
      kind: "permanent",
      error: { category: "auth", httpStatus: 401, needsReauth: true },
    });

    // A 403 is a missing permission or role, not a dead token: the account is not marked for reconnect.
    queueFetch(jsonResponse({ status: 403, code: "ACCESS_DENIED", message: "Not enough permissions" }, 403));
    expect(await runPublishStep(linkedinAdapter, ctx, fakePost(), null)).toMatchObject({ kind: "permanent", error: { category: "validation", code: "ACCESS_DENIED" } });

    queueFetch(jsonResponse(fixture("error-version"), 426));
    expect(await runPublishStep(linkedinAdapter, ctx, fakePost(), null)).toMatchObject({ kind: "permanent", error: { category: "validation", code: "NONEXISTENT_VERSION" } });

    queueFetch(jsonResponse(fixture("error-throttle"), 429, { "x-ratelimit-reset": "1795957200" }));
    expect(await runPublishStep(linkedinAdapter, ctx, fakePost(), null)).toMatchObject({
      kind: "retryable",
      error: { category: "rate_limit", httpStatus: 429 },
      retryAt: new Date(1795957200 * 1000),
    });
    // LinkedIn documents no reset header: without one the scheduler's default delay applies.
    queueFetch(jsonResponse(fixture("error-throttle"), 429));
    expect(await runPublishStep(linkedinAdapter, ctx, fakePost(), null)).toMatchObject({ kind: "retryable", retryAt: null });

    queueFetch(jsonResponse({ status: 503, message: "Service unavailable" }, 503));
    expect(await runPublishStep(linkedinAdapter, ctx, fakePost(), null)).toMatchObject({ kind: "retryable", error: { category: "platform", httpStatus: 503 } });
  });

  it("reports an unknown outcome when the post request gets no usable answer", async () => {
    queueFetch(timeoutError());
    expect(await runPublishStep(linkedinAdapter, ctx, fakePost(), null)).toMatchObject({
      kind: "unknown_outcome",
      error: { category: "network", outcomeUnknown: true },
    });
    // 201 without the id header: LinkedIn accepted it, so it is never sent again blindly.
    queueFetch(new Response(null, { status: 201 }));
    expect(await runPublishStep(linkedinAdapter, ctx, fakePost(), null)).toMatchObject({ kind: "unknown_outcome", error: { code: "unexpected_response" } });
    // A timeout while uploading the image (before any post exists) is an ordinary retry.
    queueFetch(timeoutError());
    expect((await runPublishStep(linkedinAdapter, ctx, fakePost({ media: [fakeImage()] }), null)).kind).toBe("retryable");
  });
});

describe("linkedin comments and statistics", () => {
  it("refuses comments for a member profile", async () => {
    await expect(linkedinAdapter.fetchComments!(ctx, { cursor: null, since: null, externalPostId: SHARE })).rejects.toMatchObject({ code: "not_supported" });
    await expect(linkedinAdapter.deleteComment!(ctx, "urn:li:comment:(urn:li:activity:1,2)")).rejects.toMatchObject({ code: "not_supported" });
  });

  it("maps a Company Page's comments from the fixture", async () => {
    const { calls } = queueFetch(jsonResponse(fixture("comments")));
    const page = await linkedinAdapter.fetchComments!(orgCtx, { cursor: null, since: null, externalPostId: SHARE });
    expect(calls[0]!.url.toString()).toBe(`https://api.linkedin.com/rest/socialActions/${encodeURIComponent(SHARE)}/comments?start=0&count=50`);
    expect(page.nextCursor).toBeNull();
    expect(page.items).toHaveLength(2);
    expect(page.items[0]).toEqual({
      externalCommentId: "urn:li:comment:(urn:li:activity:7000000000000000002,7100000000000000001)",
      externalPostId: SHARE,
      externalParentId: null,
      authorExternalId: "urn:li:person:fakeMember02",
      authorName: null,
      authorAvatarUrl: null,
      body: "Congratulations!",
      isHidden: false,
      isOwn: false,
      platformCreatedAt: new Date(1795953600000),
    });
    expect(page.items[1]).toMatchObject({ isOwn: true, externalParentId: page.items[0]!.externalCommentId });
  });

  it("replies and deletes as the Company Page", async () => {
    const parent = "urn:li:comment:(urn:li:activity:7000000000000000002,7100000000000000001)";
    expect(parseLinkedInCommentUrn(parent)).toEqual({ threadUrn: "urn:li:activity:7000000000000000002", id: "7100000000000000001" });
    expect(parseLinkedInCommentUrn("urn:li:share:1")).toBeNull();

    const { calls } = queueFetch(
      jsonResponse({ id: "7100000000000000005", commentUrn: "urn:li:comment:(urn:li:activity:7000000000000000002,7100000000000000005)" }, 201),
      new Response(null, { status: 204 }),
    );
    expect(await linkedinAdapter.replyToComment!(orgCtx, { externalCommentId: parent, externalPostId: SHARE, text: "Thank you" })).toEqual({
      externalId: "urn:li:comment:(urn:li:activity:7000000000000000002,7100000000000000005)",
      url: null,
    });
    expect(json(calls[0]!.body)).toEqual({ actor: ORG, object: SHARE, parentComment: parent, message: { text: "Thank you" } });

    await linkedinAdapter.deleteComment!(orgCtx, parent);
    expect(calls[1]!.method).toBe("DELETE");
    expect(calls[1]!.url.pathname).toBe(`/rest/socialActions/${encodeURIComponent("urn:li:activity:7000000000000000002")}/comments/7100000000000000001`);
    expect(calls[1]!.url.searchParams.get("actor")).toBe(ORG);
    await expect(linkedinAdapter.deleteComment!(orgCtx, "not-a-urn")).rejects.toMatchObject({ code: "invalid_comment_id" });
  });

  it("maps Company Page statistics per day; a missing metric stays null", async () => {
    const { calls } = queueFetch(jsonResponse(fixture("share-statistics-days")));
    const rows = await linkedinAdapter.fetchAccountMetrics!(orgCtx, { since: new Date(1795824000000), until: new Date(1795996800000) });
    expect(calls[0]!.url.search).toBe(
      `?q=organizationalEntity&organizationalEntity=${encodeURIComponent(ORG)}&timeIntervals=(timeRange:(start:1795824000000,end:1795996800000),timeGranularityType:DAY)`,
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ impressions: 200, reach: 90, clicks: 7, likes: 9, commentsCount: 2, shares: 1, followers: null, views: null });
    expect(rows[1]).toMatchObject({ impressions: 50, reach: null });
    await expect(linkedinAdapter.fetchAccountMetrics!(ctx, { since: new Date(0), until: new Date(1) })).rejects.toMatchObject({ code: "not_supported" });
  });

  it("reads post statistics for a Company Page and, with the vetted scope, for a member", async () => {
    const org = queueFetch(jsonResponse(fixture("share-statistics-posts")));
    const rows = await linkedinAdapter.fetchPostMetrics!(orgCtx, [SHARE]);
    expect(org.calls[0]!.url.search).toContain(`&shares=List(${encodeURIComponent(SHARE)})`);
    expect(rows).toEqual([expect.objectContaining({ externalPostId: SHARE, impressions: 130, reach: 60, likes: 11, commentsCount: 3, shares: 2, clicks: 4 })]);

    await expect(linkedinAdapter.fetchPostMetrics!(ctx, [SHARE])).rejects.toMatchObject({ code: "not_supported" });

    const vetted = fakeContext({ platform: "linkedin", externalAccountId: MEMBER, grantedScopes: ["w_member_social", "r_member_postAnalytics"] });
    const empty = () => jsonResponse({ elements: [] });
    const member = queueFetch(jsonResponse(fixture("member-analytics")), empty(), jsonResponse({ elements: [{ count: 12 }] }), empty(), empty());
    const memberRows = await linkedinAdapter.fetchPostMetrics!(vetted, [SHARE]);
    expect(member.calls).toHaveLength(5);
    expect(member.calls[0]!.url.search).toBe(`?q=entity&entity=(share:${encodeURIComponent(SHARE)})&queryType=IMPRESSION&aggregation=TOTAL`);
    expect(memberRows[0]).toMatchObject({ impressions: 321, reach: null, likes: 12, commentsCount: null, shares: null });
  });
});

describe("linkedin webhooks", () => {
  const sign = (body: string, secret = "fake-linkedin-client-secret") => createHmac("sha256", secret).update(`hmacsha256=${body}`).digest("hex");

  it("verifies X-LI-Signature over `hmacsha256=` + raw body and rejects tampering", () => {
    const body = JSON.stringify(fixture("webhook-notification"));
    expect(linkedinAdapter.verifyWebhook!(body, new Headers({ "X-LI-Signature": sign(body) }))).toBe(true);
    // A plain HMAC of the body (Meta's scheme) is not LinkedIn's signature.
    expect(linkedinAdapter.verifyWebhook!(body, new Headers({ "X-LI-Signature": createHmac("sha256", "fake-linkedin-client-secret").update(body).digest("hex") }))).toBe(false);
    expect(linkedinAdapter.verifyWebhook!(body.replace("Great", "Bad"), new Headers({ "X-LI-Signature": sign(body) }))).toBe(false);
    expect(linkedinAdapter.verifyWebhook!(body, new Headers({ "X-LI-Signature": sign(body, "wrong") }))).toBe(false);
    expect(linkedinAdapter.verifyWebhook!(body, new Headers({ "X-LI-Signature": "hmacsha256=abc" }))).toBe(false);
    expect(linkedinAdapter.verifyWebhook!(body, new Headers())).toBe(false);
  });

  it("accepts the separate Company Pages app secret when it is configured", async () => {
    vi.stubEnv("LINKEDIN_PAGES_CLIENT_SECRET", "fake-pages-secret");
    (await import("@/config/env")).resetEnvCache();
    const body = "{}";
    expect(linkedinAdapter.verifyWebhook!(body, new Headers({ "x-li-signature": sign(body, "fake-pages-secret") }))).toBe(true);
    expect(buildLinkedInChallengeResponse("abc")?.challengeResponse).toBe(createHmac("sha256", "fake-pages-secret").update("abc").digest("hex"));
  });

  it("builds the challenge response", () => {
    const code = "890e4665-4dfe-4ab1-b689-ed553bceeed0";
    expect(buildLinkedInChallengeResponse(code)).toEqual({
      challengeCode: code,
      challengeResponse: createHmac("sha256", "fake-linkedin-client-secret").update(code).digest("hex"),
    });
    expect(buildLinkedInChallengeResponse("")).toBeNull();
  });

  it("parses comment notifications and ignores likes", () => {
    const events = linkedinAdapter.parseWebhook!(JSON.stringify(fixture("webhook-notification")));
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      type: "comment",
      action: "created",
      externalAccountId: ORG,
      dedupeKey: "linkedin:notification:5000001",
      comment: { externalPostId: SHARE, body: "Great news", authorExternalId: "urn:li:person:fakeMember02", isOwn: false },
    });
    expect(events[1]).toMatchObject({ action: "deleted", comment: null, dedupeKey: "linkedin:notification:5000003" });
    expect(linkedinAdapter.parseWebhook!("nope")).toEqual([]);
    expect(linkedinAdapter.parseWebhook!("{}")).toEqual([]);
  });
});
