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
  type RecordedRequest,
} from "../testing/test-env";
import { Secret, type Credentials } from "../types";

import { nextQuotaReset } from "./client";
import { YOUTUBE_SCOPES, YOUTUBE_UPLOAD, youtubePushTopic } from "./constants";
import { getYouTubePushSecret, verifyYouTubePushChallenge, youtubeAdapter } from "./index";
import { validateYouTubePost, youtubeTagsLength } from "./publish";

installSocialTestEnv();

const fixture = (name: string) => loadFixture("youtube", name);
const CHANNEL = "UCfake0000000000000000001";
const VIDEO = "fakeVid0001";
const SESSION = "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&upload_id=FAKE-SESSION-0001";
const ctx = fakeContext({ platform: "youtube", externalAccountId: CHANNEL });
const videoPost = (overrides: Parameters<typeof fakePost>[0] = {}) =>
  fakePost({ text: "A description", media: [fakeVideo()], options: { title: "A test video" }, ...overrides });
const codes = (input: Parameters<typeof validateYouTubePost>[0]) =>
  validateYouTubePost(input)
    .filter((item) => item.severity === "error")
    .map((item) => item.code);
const incomplete = (lastByte?: number) =>
  new Response(null, { status: 308, headers: lastByte === undefined ? {} : { range: `bytes=0-${lastByte}` } });

beforeEach(() => {
  vi.spyOn(logger, "warn").mockImplementation(() => undefined);
  vi.spyOn(logger, "debug").mockImplementation(() => undefined);
});

describe("youtube oauth", () => {
  it("builds the authorize URL for offline access with state, without PKCE", () => {
    const url = new URL(youtubeAdapter.getAuthorizationUrl({ state: "STATE123", redirectUri: "https://app.example.test/cb", codeChallenge: "x" }));
    expect(`${url.origin}${url.pathname}`).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.get("client_id")).toBe("fake-google-client-id.apps.googleusercontent.com");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("prompt")).toBe("consent");
    expect(url.searchParams.get("state")).toBe("STATE123");
    expect(url.searchParams.get("scope")?.split(" ")).toEqual([...YOUTUBE_SCOPES]);
    expect(url.searchParams.has("code_challenge")).toBe(false);
  });

  it("exchanges the code and stores the scopes Google really granted", async () => {
    const { calls } = queueFetch(jsonResponse(fixture("token")));
    const before = Date.now();
    const tokens = await youtubeAdapter.exchangeCode({ code: "FAKE-CODE", redirectUri: "https://app.example.test/cb" });
    expect(calls[0]!.url.toString()).toBe("https://oauth2.googleapis.com/token");
    expect(Object.fromEntries(new URLSearchParams(String(calls[0]!.body)))).toEqual({
      grant_type: "authorization_code",
      code: "FAKE-CODE",
      redirect_uri: "https://app.example.test/cb",
      client_id: "fake-google-client-id.apps.googleusercontent.com",
      client_secret: "fake-google-client-secret",
    });
    expect(tokens.accessToken.reveal()).toBe("FAKE-YT-ACCESS-TOKEN-0001");
    expect(tokens.refreshToken?.reveal()).toBe("FAKE-YT-REFRESH-TOKEN-0001");
    // The person unticked comments and analytics: only two scopes came back.
    expect(tokens.scopes).toEqual(["https://www.googleapis.com/auth/youtube.upload", "https://www.googleapis.com/auth/youtube.readonly"]);
    expect(tokens.accessTokenExpiresAt!.getTime()).toBeGreaterThanOrEqual(before + 3599 * 1000);
    expect(tokens.accessTokenExpiresAt!.getTime()).toBeLessThan(before + 3700 * 1000);
  });

  it("refuses a connection that came back without a refresh token", async () => {
    queueFetch(jsonResponse(fixture("token-refreshed")));
    await expect(youtubeAdapter.exchangeCode({ code: "C", redirectUri: "https://app.example.test/cb" })).rejects.toMatchObject({
      category: "auth",
      code: "no_refresh_token",
    });
  });

  it("refreshes the access token and keeps the (non-rotating) refresh token", async () => {
    const { calls } = queueFetch(jsonResponse(fixture("token-refreshed")));
    const credentials: Credentials = { ...fakeTokenSet({ refreshToken: new Secret("FAKE-YT-REFRESH-TOKEN-0001") }), socialAccountId: "a", workspaceId: "w" };
    const tokens = await youtubeAdapter.refreshToken!(credentials);
    expect(new URLSearchParams(String(calls[0]!.body)).get("grant_type")).toBe("refresh_token");
    expect(new URLSearchParams(String(calls[0]!.body)).get("refresh_token")).toBe("FAKE-YT-REFRESH-TOKEN-0001");
    expect(tokens.accessToken.reveal()).toBe("FAKE-YT-ACCESS-TOKEN-0002");
    // Null tells the token store to keep the stored refresh token.
    expect(tokens.refreshToken).toBeNull();
  });

  it("maps invalid_grant to an auth error and a server error to a retryable one", async () => {
    const credentials: Credentials = { ...fakeTokenSet({ refreshToken: new Secret("FAKE-OLD") }), socialAccountId: "a", workspaceId: "w" };
    queueFetch(jsonResponse(fixture("error-invalid-grant"), 400));
    const error = await youtubeAdapter.refreshToken!(credentials).catch((e: unknown) => e);
    expect(error).toMatchObject({ category: "auth", code: "invalid_grant", httpStatus: 400 });
    expect(JSON.stringify(error)).not.toContain("FAKE-OLD");
    expect(JSON.stringify(error)).not.toContain("fake-google-client-secret");

    queueFetch(jsonResponse(fixture("error-backend"), 503));
    await expect(youtubeAdapter.refreshToken!(credentials)).rejects.toMatchObject({ category: "platform" });
    await expect(youtubeAdapter.refreshToken!({ ...credentials, refreshToken: null })).rejects.toMatchObject({ code: "no_refresh_token" });
  });

  it("revokes with the refresh token", async () => {
    const { calls } = queueFetch(new Response("{}", { status: 200 }));
    await youtubeAdapter.revoke!({ ...fakeTokenSet({ refreshToken: new Secret("FAKE-YT-REFRESH-TOKEN-0001") }), socialAccountId: "a", workspaceId: "w" });
    expect(calls[0]!.url.toString()).toBe("https://oauth2.googleapis.com/revoke");
    expect(String(calls[0]!.body)).toBe("token=FAKE-YT-REFRESH-TOKEN-0001");
  });

  it("lists the account's channels, or none when the Google account has no channel", async () => {
    const { calls } = queueFetch(jsonResponse(fixture("channels")), jsonResponse(fixture("channels-empty")));
    expect(await youtubeAdapter.listConnectableAccounts(fakeTokenSet())).toEqual([
      {
        externalAccountId: CHANNEL,
        accountType: "channel",
        displayName: "Fake Test Channel",
        username: "@faketestchannel",
        avatarUrl: "https://cdn.example.test/fake-yt-1.jpg",
        profileUrl: `https://www.youtube.com/channel/${CHANNEL}`,
        metadata: {},
        tokens: null,
        unavailableReason: null,
      },
    ]);
    expect(calls[0]!.url.searchParams.get("mine")).toBe("true");
    expect(await youtubeAdapter.listConnectableAccounts(fakeTokenSet())).toEqual([]);
  });
});

describe("youtube validation", () => {
  it("needs exactly one video", () => {
    expect(codes(videoPost())).toEqual([]);
    expect(codes(videoPost({ media: [] }))).toEqual(["video_required"]);
    expect(codes(videoPost({ media: [fakeImage()] }))).toEqual(["video_required"]);
    expect(codes(videoPost({ media: [fakeVideo(), fakeVideo()] }))).toEqual(["video_required"]);
    expect(codes(videoPost({ media: [fakeVideo({ sizeBytes: 0 })] }))).toEqual(["media_empty"]);
    expect(codes(videoPost({ media: [fakeVideo({ sizeBytes: 256 * 1024 ** 3 })] }))).toEqual([]);
    expect(codes(videoPost({ media: [fakeVideo({ sizeBytes: 256 * 1024 ** 3 + 1 })] }))).toEqual(["media_too_large"]);
  });

  it("checks the title at the boundary and its forbidden characters", () => {
    expect(codes(videoPost({ options: { title: "x".repeat(100) } }))).toEqual([]);
    expect(codes(videoPost({ options: { title: "x".repeat(101) } }))).toEqual(["title_too_long"]);
    expect(codes(videoPost({ options: {} }))).toEqual(["title_required"]);
    expect(codes(videoPost({ options: { title: "   " } }))).toEqual(["title_required"]);
    expect(codes(videoPost({ options: { title: "a <b>" } }))).toEqual(["title_invalid_characters"]);
    expect(codes(videoPost({ options: { title: "ok", privacyStatus: "secret" } }))).toEqual(["invalid_options"]);
  });

  it("measures the description in bytes and the tags the way YouTube counts them", () => {
    expect(codes(videoPost({ text: "x".repeat(5000) }))).toEqual([]);
    expect(codes(videoPost({ text: "x".repeat(5001) }))).toEqual(["text_too_long"]);
    // 2,500 two-byte characters are exactly 5,000 bytes.
    expect(codes(videoPost({ text: "é".repeat(2500) }))).toEqual([]);
    expect(codes(videoPost({ text: "é".repeat(2501) }))).toEqual(["text_too_long"]);
    expect(codes(videoPost({ text: "1 > 0" }))).toEqual(["text_invalid_characters"]);

    expect(youtubeTagsLength(["Foo-Baz", "Foo Baz"])).toBe(7 + 9 + 1);
    expect(codes(videoPost({ options: { title: "t", tags: ["x".repeat(249), "y".repeat(250)] } }))).toEqual([]); // 249 + 250 + 1 comma
    expect(codes(videoPost({ options: { title: "t", tags: ["x".repeat(250), "y".repeat(250)] } }))).toEqual(["tags_too_long"]);
    expect(validateYouTubePost(videoPost({ linkUrl: "https://example.test" }))).toEqual([
      expect.objectContaining({ code: "link_not_supported", severity: "warning" }),
    ]);
  });
});

describe("youtube publish (resumable upload)", () => {
  const size = 20;
  const file = Uint8Array.from({ length: size }, (_, index) => index);
  const input = videoPost({ media: [fakeVideo({ sizeBytes: size })], options: { title: "A test video", tags: ["test"], privacyStatus: "unlisted", notifySubscribers: false } });
  const uploading = (offset = 0) => ({ step: "uploading", sessionUrl: SESSION, offset, size });
  /** Serves the requested byte range of the fake file, like Storage does. */
  const storage = (request: RecordedRequest) => {
    const match = /bytes=(\d+)-(\d+)/.exec(request.headers.get("range") ?? "");
    return new Response(file.slice(Number(match![1]), Number(match![2]) + 1), { status: 206 });
  };

  it("opens an upload session and saves its address", async () => {
    const { calls } = queueFetch(new Response(null, { status: 200, headers: { location: SESSION } }));
    const result = await youtubeAdapter.publish(ctx, input, null);
    expect(result).toEqual({ kind: "continue", state: uploading(0), retryAfterSeconds: 0 });
    const call = calls[0]!;
    expect(call.method).toBe("POST");
    expect(`${call.url.origin}${call.url.pathname}`).toBe("https://www.googleapis.com/upload/youtube/v3/videos");
    expect(Object.fromEntries(call.url.searchParams)).toEqual({ uploadType: "resumable", part: "snippet,status", notifySubscribers: "false" });
    expect(call.headers.get("authorization")).toBe(`Bearer ${FAKE_ACCESS_TOKEN}`);
    expect(call.headers.get("x-upload-content-length")).toBe("20");
    expect(call.headers.get("x-upload-content-type")).toBe("video/mp4");
    expect(JSON.parse(String(call.body))).toEqual({
      snippet: { title: "A test video", description: "A description", tags: ["test"] },
      status: { privacyStatus: "unlisted" },
    });
    // The saved state holds no access token.
    expect(JSON.stringify(result)).not.toContain(FAKE_ACCESS_TOKEN);
  });

  it("asks the session for its offset, uploads the rest and returns the video", async () => {
    const { calls } = queueFetch(incomplete(), storage, jsonResponse(fixture("video-inserted"), 201));
    const result = await youtubeAdapter.publish(ctx, input, uploading(0));
    expect(result).toEqual({ kind: "done", externalPostId: VIDEO, externalPostUrl: `https://www.youtube.com/watch?v=${VIDEO}` });

    expect(calls[0]!.method).toBe("PUT");
    expect(calls[0]!.headers.get("content-range")).toBe("bytes */20");
    expect(calls[0]!.body).toBeUndefined();
    expect(calls[1]!.url.host).toBe("storage.example.test");
    expect(calls[1]!.headers.get("range")).toBe("bytes=0-19");
    expect(calls[1]!.headers.has("authorization")).toBe(false);
    expect(calls[2]!.url.toString()).toBe(SESSION);
    expect(calls[2]!.headers.get("content-range")).toBe("bytes 0-19/20");
    expect([...(calls[2]!.body as Uint8Array)]).toEqual([...file]);
  });

  it("resumes from the byte Google reports, not from the saved offset", async () => {
    // The state says 0, but an earlier chunk reached Google before its answer was lost.
    const { calls } = queueFetch(incomplete(11), storage, jsonResponse(fixture("video-inserted"), 200));
    await youtubeAdapter.publish(ctx, input, uploading(0));
    expect(calls[1]!.headers.get("range")).toBe("bytes=12-19");
    expect(calls[2]!.headers.get("content-range")).toBe("bytes 12-19/20");
    expect([...(calls[2]!.body as Uint8Array)]).toEqual([12, 13, 14, 15, 16, 17, 18, 19]);
  });

  it("sends a large file in chunks and saves progress when the step's time budget is used", async () => {
    const big = YOUTUBE_UPLOAD.chunkBytes * 2 + 5;
    const bigInput = videoPost({ media: [fakeVideo({ sizeBytes: big })] });
    const chunk = (request: RecordedRequest) => {
      const match = /bytes=(\d+)-(\d+)/.exec(request.headers.get("range") ?? "");
      return new Response(new Uint8Array(Number(match![2]) - Number(match![1]) + 1), { status: 206 });
    };
    const state = { step: "uploading", sessionUrl: SESSION, offset: 0, size: big };

    // Every chunk is the same size (a multiple of 256 KB) except the last.
    expect(YOUTUBE_UPLOAD.chunkBytes % (256 * 1024)).toBe(0);
    const all = queueFetch(incomplete(), chunk, incomplete(YOUTUBE_UPLOAD.chunkBytes - 1), chunk, incomplete(YOUTUBE_UPLOAD.chunkBytes * 2 - 1), chunk, jsonResponse(fixture("video-inserted"), 201));
    expect((await youtubeAdapter.publish(ctx, bigInput, state)).kind).toBe("done");
    expect(all.calls.filter((call) => call.method === "PUT").map((call) => call.headers.get("content-range"))).toEqual([
      `bytes */${big}`,
      `bytes 0-${YOUTUBE_UPLOAD.chunkBytes - 1}/${big}`,
      `bytes ${YOUTUBE_UPLOAD.chunkBytes}-${YOUTUBE_UPLOAD.chunkBytes * 2 - 1}/${big}`,
      `bytes ${YOUTUBE_UPLOAD.chunkBytes * 2}-${big - 1}/${big}`,
    ]);

    // Time budget used after the first chunk: stop and save where Google is.
    const clock = vi.spyOn(Date, "now");
    let time = 1_000_000;
    clock.mockImplementation(() => time);
    queueFetch(incomplete(), chunk, (request) => {
      time += YOUTUBE_UPLOAD.stepBudgetMs;
      void request;
      return incomplete(YOUTUBE_UPLOAD.chunkBytes - 1);
    });
    expect(await youtubeAdapter.publish(ctx, bigInput, state)).toEqual({
      kind: "continue",
      state: { ...state, offset: YOUTUBE_UPLOAD.chunkBytes },
      retryAfterSeconds: 0,
    });
  });

  it("returns the video without uploading again when the upload had already completed", async () => {
    const { calls } = queueFetch(jsonResponse(fixture("video-inserted"), 200));
    expect(await youtubeAdapter.publish(ctx, input, uploading(0))).toMatchObject({ kind: "done", externalPostId: VIDEO });
    expect(calls).toHaveLength(1);
  });

  it("opens a new session when the old one has expired", async () => {
    const { calls } = queueFetch(new Response(null, { status: 404 }), new Response(null, { status: 200, headers: { location: `${SESSION}-NEW` } }));
    expect(await youtubeAdapter.publish(ctx, input, uploading(12))).toEqual({
      kind: "continue",
      state: { step: "uploading", sessionUrl: `${SESSION}-NEW`, offset: 0, size },
      retryAfterSeconds: 0,
    });
    expect(calls[1]!.method).toBe("POST");
  });

  it("refuses a session address on an unexpected host, a bad state and a file of the wrong size", async () => {
    queueFetch(new Response(null, { status: 200, headers: { location: "https://evil.example.test/upload" } }));
    await expect(youtubeAdapter.publish(ctx, input, null)).rejects.toMatchObject({ code: "unexpected_upload_host" });
    await expect(youtubeAdapter.publish(ctx, input, { step: "uploading", sessionUrl: "https://evil.example.test/u", offset: 0, size })).rejects.toMatchObject({
      code: "unexpected_upload_host",
    });
    await expect(youtubeAdapter.publish(ctx, input, { step: "other" })).rejects.toMatchObject({ code: "invalid_publish_state" });
    queueFetch(new Response(null, { status: 200 }));
    await expect(youtubeAdapter.publish(ctx, input, null)).rejects.toMatchObject({ code: "unexpected_response" });
    queueFetch(incomplete(), new Response(new Uint8Array(3), { status: 206 }));
    await expect(youtubeAdapter.publish(ctx, input, uploading(0))).rejects.toMatchObject({ category: "media", code: "media_size_mismatch" });
  });

  it("maps platform failures to the scheduler's outcome kinds", async () => {
    queueFetch(jsonResponse(fixture("error-invalid-title"), 400));
    expect(await runPublishStep(youtubeAdapter, ctx, input, null)).toMatchObject({
      kind: "permanent",
      error: { category: "validation", code: "invalidTitle", httpStatus: 400 },
    });

    queueFetch(jsonResponse(fixture("error-unauthorized"), 401));
    expect(await runPublishStep(youtubeAdapter, ctx, input, null)).toMatchObject({ kind: "permanent", error: { category: "auth", code: "authError", needsReauth: true } });

    queueFetch(jsonResponse({ error: { code: 403, errors: [{ reason: "insufficientPermissions" }], message: "Insufficient Permission" } }, 403));
    expect(await runPublishStep(youtubeAdapter, ctx, input, null)).toMatchObject({ kind: "permanent", error: { category: "auth" } });

    // Quota: retried after the daily reset at midnight Pacific Time (08:00 UTC in winter).
    queueFetch(jsonResponse(fixture("error-quota"), 403));
    expect(await runPublishStep(youtubeAdapter, ctx, input, null)).toMatchObject({
      kind: "retryable",
      error: { category: "quota", code: "quotaExceeded", httpStatus: 403 },
      retryAt: new Date("2026-11-30T08:00:00.000Z"),
    });
    queueFetch(jsonResponse({ error: { code: 400, errors: [{ reason: "uploadLimitExceeded" }] } }, 400));
    expect(await runPublishStep(youtubeAdapter, ctx, input, null)).toMatchObject({ kind: "retryable", error: { category: "quota" } });

    queueFetch(jsonResponse({ error: { code: 429, errors: [{ reason: "rateLimitExceeded" }] } }, 429, { "retry-after": "30" }));
    expect(await runPublishStep(youtubeAdapter, ctx, input, null)).toMatchObject({
      kind: "retryable",
      error: { category: "rate_limit" },
      retryAt: new Date(ctx.now!().getTime() + 30_000),
    });
    queueFetch(jsonResponse({ error: { code: 403, errors: [{ reason: "rateLimitExceeded" }] } }, 403));
    expect(await runPublishStep(youtubeAdapter, ctx, input, null)).toMatchObject({ kind: "retryable", error: { category: "rate_limit" } });

    queueFetch(incomplete(), storage, jsonResponse(fixture("error-backend"), 503));
    expect(await runPublishStep(youtubeAdapter, ctx, input, uploading(0))).toMatchObject({
      kind: "retryable",
      error: { category: "platform", httpStatus: 503, outcomeUnknown: false },
    });
  });

  it("treats a timeout during the upload as resumable, because the session is asked again", async () => {
    queueFetch(incomplete(), storage, timeoutError());
    const timedOut = await runPublishStep(youtubeAdapter, ctx, input, uploading(0));
    expect(timedOut).toMatchObject({ kind: "retryable", error: { category: "network", code: "timeout", outcomeUnknown: false } });

    // Next run: the session says the upload completed. No second upload.
    const next = queueFetch(jsonResponse(fixture("video-inserted"), 201));
    expect(await runPublishStep(youtubeAdapter, ctx, input, uploading(0))).toMatchObject({ kind: "done", externalPostId: VIDEO });
    expect(next.calls).toHaveLength(1);
  });

  it("reports an unknown outcome when Google stored the video but the answer is unreadable", async () => {
    queueFetch(incomplete(), storage, new Response("<html>", { status: 201 }));
    expect(await runPublishStep(youtubeAdapter, ctx, input, uploading(0))).toMatchObject({ kind: "unknown_outcome", error: { code: "unexpected_response" } });
  });

  it("verifies an unknown outcome through the saved session", async () => {
    const fingerprint = { text: "A description", title: "A test video", notBefore: new Date(), state: uploading(0) };
    queueFetch(jsonResponse(fixture("video-inserted"), 200));
    expect(await youtubeAdapter.findRecentPost!(ctx, fingerprint)).toEqual({
      externalPostId: VIDEO,
      externalPostUrl: `https://www.youtube.com/watch?v=${VIDEO}`,
      publishedAt: null,
    });
    queueFetch(incomplete(5));
    expect(await youtubeAdapter.findRecentPost!(ctx, fingerprint)).toBeNull();
    expect(await youtubeAdapter.findRecentPost!(ctx, { ...fingerprint, state: null })).toBeNull();
  });

  it("computes the quota reset as the next midnight Pacific Time, in winter and in summer", () => {
    expect(nextQuotaReset(new Date("2026-11-29T12:00:00.000Z"))).toEqual(new Date("2026-11-30T08:00:00.000Z"));
    expect(nextQuotaReset(new Date("2026-07-01T06:59:59.000Z"))).toEqual(new Date("2026-07-01T07:00:00.000Z"));
    expect(nextQuotaReset(new Date("2026-07-01T07:00:00.000Z"))).toEqual(new Date("2026-07-02T07:00:00.000Z"));
  });
});

describe("youtube comments and metrics", () => {
  it("maps comment threads and replies from the fixture", async () => {
    const { calls } = queueFetch(jsonResponse(fixture("comment-threads")));
    const page = await youtubeAdapter.fetchComments!(ctx, { cursor: null, since: null });
    expect(calls[0]!.url.pathname).toBe("/youtube/v3/commentThreads");
    expect(calls[0]!.url.searchParams.get("allThreadsRelatedToChannelId")).toBe(CHANNEL);
    expect(calls[0]!.url.searchParams.get("order")).toBe("time");
    expect(page.nextCursor).toBe("FAKE_NEXT_PAGE");
    expect(page.items).toHaveLength(3);
    expect(page.items[0]).toEqual({
      externalCommentId: "Ugfake0000000000000001",
      externalPostId: VIDEO,
      externalParentId: null,
      authorExternalId: "UCfakeviewer000000000001",
      authorName: "@testviewer1",
      authorAvatarUrl: "https://cdn.example.test/fake-viewer-1.jpg",
      // The plain text, never the HTML form.
      body: "Nice video",
      isHidden: false,
      isOwn: false,
      platformCreatedAt: new Date("2026-11-29T12:30:00Z"),
    });
    expect(page.items[1]).toMatchObject({ externalParentId: "Ugfake0000000000000001", isOwn: true });
    expect(page.items[2]).toMatchObject({ isHidden: true, externalPostId: VIDEO });
  });

  it("reads one video's comments and stops paging once nothing is new", async () => {
    const { calls } = queueFetch(jsonResponse(fixture("comment-threads")), jsonResponse(fixture("comment-threads")));
    const page = await youtubeAdapter.fetchComments!(ctx, { cursor: "TOKEN", since: new Date("2026-11-29T12:40:00Z"), externalPostId: VIDEO });
    expect(calls[0]!.url.searchParams.get("videoId")).toBe(VIDEO);
    expect(calls[0]!.url.searchParams.get("pageToken")).toBe("TOKEN");
    expect(page.items.map((item) => item.body)).toEqual(["Thanks for watching"]);
    expect(page.nextCursor).toBe("FAKE_NEXT_PAGE");
    expect(await youtubeAdapter.fetchComments!(ctx, { cursor: null, since: new Date("2026-11-30T00:00:00Z") })).toEqual({ items: [], nextCursor: null });
  });

  it("replies to the top-level comment and moderates with setModerationStatus", async () => {
    const { calls } = queueFetch(
      jsonResponse(fixture("comment-created")),
      new Response(null, { status: 204 }),
      new Response(null, { status: 204 }),
      new Response(null, { status: 204 }),
    );
    const reply = await youtubeAdapter.replyToComment!(ctx, { externalCommentId: "Ugfake0000000000000001.reply0001", externalPostId: VIDEO, text: "Thank you" });
    expect(reply.externalId).toBe("Ugfake0000000000000001.reply0002");
    expect(JSON.parse(String(calls[0]!.body))).toEqual({ snippet: { parentId: "Ugfake0000000000000001", textOriginal: "Thank you" } });

    await youtubeAdapter.setCommentHidden!(ctx, "c1", true);
    await youtubeAdapter.setCommentHidden!(ctx, "c1", false);
    await youtubeAdapter.deleteComment!(ctx, "c1");
    expect(calls.slice(1).map((call) => `${call.method} ${call.url.pathname} ${call.url.searchParams.get("moderationStatus")}`)).toEqual([
      "POST /youtube/v3/comments/setModerationStatus heldForReview",
      "POST /youtube/v3/comments/setModerationStatus published",
      "POST /youtube/v3/comments/setModerationStatus rejected",
    ]);

    queueFetch(jsonResponse({ error: { code: 403, errors: [{ reason: "commentsDisabled" }], message: "Comments are disabled" } }, 403));
    await expect(youtubeAdapter.replyToComment!(ctx, { externalCommentId: "c", externalPostId: VIDEO, text: "x" })).rejects.toMatchObject({
      category: "validation",
      code: "commentsDisabled",
    });
  });

  it("maps the Analytics report per day; impressions and reach are not available", async () => {
    const { calls } = queueFetch(jsonResponse(fixture("analytics-report")), jsonResponse(fixture("analytics-report-empty")));
    const rows = await youtubeAdapter.fetchAccountMetrics!(ctx, { since: new Date("2026-11-27T00:00:00Z"), until: new Date("2026-11-29T00:00:00Z") });
    expect(calls[0]!.url.host).toBe("youtubeanalytics.googleapis.com");
    expect(calls[0]!.url.searchParams.get("ids")).toBe("channel==MINE");
    expect(calls[0]!.url.searchParams.get("startDate")).toBe("2026-11-27");
    // `until` is exclusive; the API's endDate is inclusive.
    expect(calls[0]!.url.searchParams.get("endDate")).toBe("2026-11-28");
    expect(rows).toEqual([
      { date: "2026-11-27", impressions: null, views: 100, reach: null, likes: 8, commentsCount: 1, shares: 0, saves: null, clicks: null, followers: null, raw: { views: 100, likes: 8, comments: 1, shares: 0, estimatedMinutesWatched: 240, subscribersGained: 2 } },
      expect.objectContaining({ date: "2026-11-28", views: 140, likes: 12 }),
    ]);
    // No rows means no data, not zeros.
    expect(await youtubeAdapter.fetchAccountMetrics!(ctx, { since: new Date("2026-11-27T00:00:00Z"), until: new Date("2026-11-29T00:00:00Z") })).toEqual([]);
  });

  it("maps video statistics; hidden counts stay null", async () => {
    const { calls } = queueFetch(jsonResponse(fixture("video-statistics")));
    const rows = await youtubeAdapter.fetchPostMetrics!(ctx, [VIDEO, "fakeVid0002"]);
    expect(calls[0]!.url.searchParams.get("id")).toBe(`${VIDEO},fakeVid0002`);
    expect(rows[0]).toMatchObject({ externalPostId: VIDEO, views: 1500, likes: 75, commentsCount: 9, impressions: null, shares: null });
    expect(rows[1]).toMatchObject({ externalPostId: "fakeVid0002", views: 20, likes: null, commentsCount: null });
    expect(await youtubeAdapter.fetchPostMetrics!(ctx, [])).toEqual([]);
  });
});

describe("youtube push notifications", () => {
  const push = fixture("push-notification") as { body: string };
  const sign = (body: string, secret: string) => `sha1=${createHmac("sha1", secret).update(body).digest("hex")}`;

  it("matches the HMAC-SHA1 known vector (RFC 2202, case 2) used by the signature scheme", () => {
    expect(createHmac("sha1", "Jefe").update("what do ya want for nothing?").digest("hex")).toBe("effcdf6ae5eb2fa2d27416d5f184df9c259a7c79");
  });

  it("verifies X-Hub-Signature with the derived hub secret and rejects tampering", () => {
    const secret = getYouTubePushSecret()!;
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    expect(secret).not.toContain("fake-google-client-secret");
    expect(youtubeAdapter.verifyWebhook!(push.body, new Headers({ "X-Hub-Signature": sign(push.body, secret) }))).toBe(true);
    expect(youtubeAdapter.verifyWebhook!(push.body.replace(VIDEO, "otherVid001"), new Headers({ "X-Hub-Signature": sign(push.body, secret) }))).toBe(false);
    expect(youtubeAdapter.verifyWebhook!(push.body, new Headers({ "X-Hub-Signature": sign(push.body, "wrong") }))).toBe(false);
    expect(youtubeAdapter.verifyWebhook!(push.body, new Headers({ "X-Hub-Signature": "sha256=abcd" }))).toBe(false);
    expect(youtubeAdapter.verifyWebhook!(push.body, new Headers())).toBe(false);
  });

  it("echoes the hub challenge only for the channel's own topic", () => {
    const params = new URLSearchParams({ "hub.mode": "subscribe", "hub.topic": youtubePushTopic(CHANNEL), "hub.challenge": "abc123", "hub.lease_seconds": "432000" });
    expect(verifyYouTubePushChallenge(params, CHANNEL)).toBe("abc123");
    expect(verifyYouTubePushChallenge(params, "UCsomeoneelse0000000000001")).toBeNull();
    params.set("hub.mode", "denied");
    expect(verifyYouTubePushChallenge(params, CHANNEL)).toBeNull();
  });

  it("parses the Atom notification into a post event", () => {
    expect(youtubeAdapter.parseWebhook!(push.body)).toEqual([
      {
        type: "post",
        action: "published",
        externalAccountId: CHANNEL,
        dedupeKey: `youtube:video:${VIDEO}:2026-11-29T12:00:20.000Z`,
        externalPostId: VIDEO,
        occurredAt: new Date("2026-11-29T12:00:20Z"),
      },
    ]);
    const edited = push.body.replace("<updated>2026-11-29T12:00:20+00:00</updated>\n </entry>", "<updated>2026-11-30T09:00:00+00:00</updated>\n </entry>");
    expect(youtubeAdapter.parseWebhook!(edited)[0]).toMatchObject({ action: "updated" });
    expect(youtubeAdapter.parseWebhook!("<feed></feed>")).toEqual([]);
    expect(youtubeAdapter.parseWebhook!("<entry><yt:videoId>bad id!</yt:videoId><yt:channelId>x</yt:channelId></entry>")).toEqual([]);
  });
});
