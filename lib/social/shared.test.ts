// @vitest-environment node
import { createHmac } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import { resetEnvCache } from "@/config/env";
import { PLATFORM_IDS } from "@/config/platforms";

import { PLATFORM_CAPABILITIES, deriveCapabilities, getPlatformCapabilities } from "./capabilities";
import { SocialApiError } from "./errors";
import { LINKEDIN_DEFAULT_API_VERSION_SUNSET } from "./linkedin/constants";
import { META_GRAPH_VERSION_SUNSET, categoryFromMetaError, metaGraphVersion, parseMetaUsageHeaders } from "./meta-shared/graph";
import { checkMetaMessage, type MetaMessagingConfig } from "./meta-shared/messaging";
import { parseMetaSignedRequest, safeEqualText, verifyMetaChallenge, verifyMetaSignature } from "./meta-shared/webhooks";
import { parseDate, toNumberOrNull, utcDays } from "./parse";
import { PLATFORM_USES_PKCE, getAdapter, hasAdapter, isPlatformAvailable, listAvailableAdapters } from "./registry";
import { installSocialTestEnv } from "./testing/test-env";
import { codePointLength, countHashtags, countMentions } from "./validation";

installSocialTestEnv();

const YT = "https://www.googleapis.com/auth/";

describe("capabilities", () => {
  it("has no capability at all for a platform without an adapter", () => {
    const none = getPlatformCapabilities("x");
    expect(Object.values(none.publish).some(Boolean)).toBe(false);
    expect(none.comments).toEqual({ read: false, reply: false, hide: false, delete: false });
    expect(none.webhooks).toBe(false);
  });

  it("declares what the official APIs do not offer as false", () => {
    expect(PLATFORM_CAPABILITIES.instagram?.publish.text).toBe(false);
    expect(PLATFORM_CAPABILITIES.instagram?.publish.link).toBe(false);
    expect(PLATFORM_CAPABILITIES.facebook?.publish.poll).toBe(false);
    expect(PLATFORM_CAPABILITIES.linkedin?.messaging).toEqual({ read: false, send: false, replyWindowHours: null });
    expect(PLATFORM_CAPABILITIES.linkedin?.comments.hide).toBe(false);
    expect(PLATFORM_CAPABILITIES.youtube?.messaging.send).toBe(false);
    expect(PLATFORM_CAPABILITIES.youtube?.publish).toMatchObject({ text: false, image: false, video: true, story: false });
    expect(PLATFORM_CAPABILITIES.facebook?.messaging.replyWindowHours).toBe(24);
  });

  it("returns a copy, so callers cannot change the matrix", () => {
    const copy = getPlatformCapabilities("facebook");
    copy.publish.text = false;
    expect(getPlatformCapabilities("facebook").publish.text).toBe(true);
  });

  it("derives Facebook capabilities from the granted permissions", () => {
    const none = deriveCapabilities("facebook", []);
    expect(none.publish.text).toBe(false);
    expect(none.comments.read).toBe(false);

    const publishOnly = deriveCapabilities("facebook", ["pages_show_list", "pages_manage_posts"]);
    expect(publishOnly.publish).toMatchObject({ text: true, image: true, video: true, link: true, poll: false });
    expect(publishOnly.comments).toEqual({ read: false, reply: false, hide: false, delete: false });
    expect(publishOnly.messaging.send).toBe(false);
    expect(publishOnly.analytics).toEqual({ account: false, post: false });
    expect(publishOnly.webhooks).toBe(false);

    // Reading comments needs BOTH read permissions.
    expect(deriveCapabilities("facebook", ["pages_read_engagement"]).comments.read).toBe(false);
    const engagement = deriveCapabilities("facebook", [
      "pages_read_engagement",
      "pages_read_user_content",
      "pages_manage_engagement",
      "pages_messaging",
      "read_insights",
      "pages_manage_metadata",
    ]);
    expect(engagement.comments).toEqual({ read: true, reply: true, hide: true, delete: true });
    expect(engagement.messaging).toEqual({ read: true, send: true, replyWindowHours: 24 });
    expect(engagement.analytics).toEqual({ account: true, post: true });
    expect(engagement.webhooks).toBe(true);
    expect(engagement.publish.text).toBe(false);
  });

  it("derives Instagram, LinkedIn and YouTube capabilities", () => {
    const instagram = deriveCapabilities("instagram", ["instagram_business_basic", "instagram_business_content_publish"]);
    expect(instagram.publish).toMatchObject({ image: true, video: true, carousel: true, story: true, text: false });
    expect(instagram.comments.read).toBe(false);
    expect(instagram.limits).toEqual({ maxTextLength: 2200, maxMedia: 20, maxHashtags: 30 });

    // A member profile with the self-serve scopes: posting only.
    const member = deriveCapabilities("linkedin", ["openid", "profile", "w_member_social"]);
    expect(member.publish).toMatchObject({ text: true, image: true, link: true, video: false });
    expect(member.comments).toEqual({ read: false, reply: false, hide: false, delete: false });
    expect(member.analytics).toEqual({ account: false, post: false });
    expect(member.webhooks).toBe(false);
    expect(deriveCapabilities("linkedin", ["w_member_social", "r_member_postAnalytics"]).analytics).toEqual({
      account: false,
      post: true,
    });
    const page = deriveCapabilities("linkedin", ["w_organization_social", "r_organization_social_feed", "w_organization_social_feed", "rw_organization_admin"]);
    expect(page.comments).toEqual({ read: true, reply: true, hide: false, delete: true });
    expect(page.analytics.account).toBe(true);

    // Google lets people untick scopes: upload without comments or analytics.
    const upload = deriveCapabilities("youtube", [`${YT}youtube.upload`]);
    expect(upload.publish.video).toBe(true);
    expect(upload.comments.read).toBe(false);
    expect(upload.analytics).toEqual({ account: false, post: false });
    const full = deriveCapabilities("youtube", [`${YT}youtube.upload`, `${YT}youtube.force-ssl`, `${YT}yt-analytics.readonly`]);
    expect(full.comments).toEqual({ read: true, reply: true, hide: true, delete: true });
    expect(full.analytics).toEqual({ account: true, post: true });
  });
});

describe("registry", () => {
  it("returns the four first adapters, each implementing the contract", () => {
    for (const platform of ["facebook", "instagram", "linkedin", "youtube"] as const) {
      const adapter = getAdapter(platform);
      expect(adapter.platform).toBe(platform);
      expect(adapter.capabilities).toEqual(getPlatformCapabilities(platform));
      expect(typeof adapter.getAuthorizationUrl).toBe("function");
      expect(typeof adapter.publish).toBe("function");
      expect(typeof adapter.validatePost).toBe("function");
      expect(PLATFORM_USES_PKCE[platform]).toBe(false);
    }
    expect(listAvailableAdapters().map((adapter) => adapter.platform)).toEqual(["facebook", "instagram", "linkedin", "youtube"]);
  });

  it("omits what a platform's official API does not support", () => {
    expect(getAdapter("linkedin").sendMessage).toBeUndefined();
    expect(getAdapter("linkedin").setCommentHidden).toBeUndefined();
    expect(getAdapter("linkedin").findRecentPost).toBeUndefined();
    expect(getAdapter("youtube").sendMessage).toBeUndefined();
    expect(getAdapter("youtube").fetchConversations).toBeUndefined();
    expect(getAdapter("facebook").refreshToken).toBeUndefined();
    expect(getAdapter("facebook").revoke).toBeUndefined();
    expect(getAdapter("instagram").refreshToken).toBeDefined();
  });

  it("refuses platforms without an adapter", () => {
    for (const platform of PLATFORM_IDS.filter((id) => !hasAdapter(id))) {
      expect(() => getAdapter(platform, { includeDisabled: true })).toThrow(SocialApiError);
      expect(isPlatformAvailable(platform)).toBe(false);
    }
    expect(() => getAdapter("x")).toThrow(expect.objectContaining({ code: "platform_not_supported", category: "validation" }));
  });

  it("respects the feature flag", () => {
    vi.stubEnv("ENABLED_PLATFORMS", "facebook");
    resetEnvCache();
    expect(getAdapter("facebook").platform).toBe("facebook");
    expect(() => getAdapter("youtube")).toThrow(expect.objectContaining({ code: "platform_disabled" }));
    expect(getAdapter("youtube", { includeDisabled: true }).platform).toBe("youtube");
    expect(isPlatformAvailable("youtube")).toBe(false);
    expect(listAvailableAdapters().map((adapter) => adapter.platform)).toEqual(["facebook"]);

    vi.stubEnv("ENABLED_PLATFORMS", "");
    resetEnvCache();
    expect(listAvailableAdapters()).toEqual([]);
  });
});

describe("meta shared", () => {
  it("uses the configured Graph version or the default", () => {
    expect(metaGraphVersion()).toBe("v27.0");
    vi.stubEnv("META_GRAPH_VERSION", "v26.0");
    resetEnvCache();
    expect(metaGraphVersion()).toBe("v26.0");
  });

  it("maps Meta error codes to categories", () => {
    expect(categoryFromMetaError(400, { code: 190 })).toBe("auth");
    expect(categoryFromMetaError(400, { code: 102 })).toBe("auth");
    expect(categoryFromMetaError(403, { code: 200 })).toBe("auth");
    expect(categoryFromMetaError(403, { code: 299 })).toBe("auth");
    // Code 10 is also "outside the messaging window": not a reason to reconnect.
    expect(categoryFromMetaError(403, { code: 10 })).toBe("validation");
    for (const code of [4, 17, 32, 613, 80001, 80002, 80006, 341, 368]) {
      expect(categoryFromMetaError(400, { code })).toBe("rate_limit");
    }
    expect(categoryFromMetaError(500, { code: 1 })).toBe("platform");
    expect(categoryFromMetaError(500, { code: 2 })).toBe("platform");
    expect(categoryFromMetaError(400, { code: 9999, is_transient: true })).toBe("platform");
    expect(categoryFromMetaError(400, { code: 100 })).toBe("validation");
    expect(categoryFromMetaError(400, { code: 506 })).toBe("validation");
    expect(categoryFromMetaError(400, { code: 9004, error_subcode: 2207052 })).toBe("media");
    expect(categoryFromMetaError(429, {})).toBe("rate_limit");
    expect(categoryFromMetaError(503, {})).toBe("platform");
    expect(categoryFromMetaError(401, {})).toBe("auth");
  });

  it("parses the usage headers", () => {
    const now = new Date("2026-11-29T12:00:00Z");
    const headers = new Headers({
      "x-app-usage": JSON.stringify({ call_count: 28, total_time: 15, total_cputime: 10 }),
      "x-business-use-case-usage": JSON.stringify({
        "100000000000001": [{ type: "pages", call_count: 100, total_cputime: 25, total_time: 30, estimated_time_to_regain_access: 12 }],
      }),
    });
    expect(parseMetaUsageHeaders(headers, now)).toEqual({ usagePercent: 100, regainAccessAt: new Date("2026-11-29T12:12:00Z") });
    expect(parseMetaUsageHeaders(new Headers(), now)).toEqual({ usagePercent: null, regainAccessAt: null });
    expect(parseMetaUsageHeaders(new Headers({ "x-app-usage": "not json" }), now).usagePercent).toBeNull();
  });

  it("verifies X-Hub-Signature-256 against a known HMAC-SHA256 vector (RFC 4231, case 2)", () => {
    const body = "what do ya want for nothing?";
    const digest = "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843";
    expect(verifyMetaSignature(body, `sha256=${digest}`, "Jefe")).toBe(true);
    expect(verifyMetaSignature(body, `sha256=${digest.toUpperCase()}`, "Jefe")).toBe(true);
    expect(verifyMetaSignature(`${body} `, `sha256=${digest}`, "Jefe")).toBe(false);
    expect(verifyMetaSignature(body, `sha256=${digest}`, "jefe")).toBe(false);
    expect(verifyMetaSignature(body, `sha1=${digest}`, "Jefe")).toBe(false);
    expect(verifyMetaSignature(body, digest, "Jefe")).toBe(false);
    expect(verifyMetaSignature(body, `sha256=${digest.slice(0, 62)}`, "Jefe")).toBe(false);
    expect(verifyMetaSignature(body, "sha256=zz", "Jefe")).toBe(false);
    expect(verifyMetaSignature(body, null, "Jefe")).toBe(false);
    expect(verifyMetaSignature(body, `sha256=${digest}`, "")).toBe(false);
  });

  it("signs the raw bytes: an escaped-unicode body and its decoded form differ", () => {
    const raw = '{"message":"caf\\u00e9"}';
    const signature = `sha256=${createHmac("sha256", "s3cret").update(raw).digest("hex")}`;
    expect(verifyMetaSignature(raw, signature, "s3cret")).toBe(true);
    expect(verifyMetaSignature(JSON.stringify(JSON.parse(raw)), signature, "s3cret")).toBe(false);
  });

  it("answers the subscription handshake only for the right verify token", () => {
    const params = (token: string, mode = "subscribe") =>
      new URLSearchParams({ "hub.mode": mode, "hub.verify_token": token, "hub.challenge": "1158201444" });
    expect(verifyMetaChallenge(params("fake-verify-token"), "fake-verify-token")).toBe("1158201444");
    expect(verifyMetaChallenge(params("wrong"), "fake-verify-token")).toBeNull();
    expect(verifyMetaChallenge(params("fake-verify-token", "unsubscribe"), "fake-verify-token")).toBeNull();
    expect(verifyMetaChallenge(params("fake-verify-token"), undefined)).toBeNull();
    expect(verifyMetaChallenge(new URLSearchParams(), "fake-verify-token")).toBeNull();
    expect(safeEqualText("a", "a")).toBe(true);
    expect(safeEqualText("a", "ab")).toBe(false);
  });

  it("verifies a data-deletion signed_request", () => {
    const payload = Buffer.from(JSON.stringify({ algorithm: "HMAC-SHA256", issued_at: 1795953600, user_id: "218471" })).toString("base64url");
    const signature = createHmac("sha256", "fake-meta-app-secret").update(payload).digest("base64url");
    expect(parseMetaSignedRequest(`${signature}.${payload}`, "fake-meta-app-secret")).toEqual({ userId: "218471" });
    expect(parseMetaSignedRequest(`${signature}.${payload}`, "other-secret")).toBeNull();
    const forged = Buffer.from(JSON.stringify({ algorithm: "HMAC-SHA256", user_id: "999" })).toString("base64url");
    expect(parseMetaSignedRequest(`${signature}.${forged}`, "fake-meta-app-secret")).toBeNull();
    expect(parseMetaSignedRequest("garbage", "fake-meta-app-secret")).toBeNull();
    expect(parseMetaSignedRequest(`${signature}.${payload}.extra`, "fake-meta-app-secret")).toBeNull();
  });

  it("enforces the 24-hour reply window and the text limits before sending", () => {
    const now = new Date("2026-11-29T12:00:00Z");
    const hoursAgo = (hours: number) => new Date(now.getTime() - hours * 3_600_000);
    const messenger: MetaMessagingConfig = { platform: "facebook", baseUrl: "https://graph.example.test", conversationPlatform: "messenger", maxText: { limit: 2000, unit: "characters" } };
    const instagram: MetaMessagingConfig = { ...messenger, platform: "instagram", conversationPlatform: "instagram", maxText: { limit: 1000, unit: "bytes" } };
    const base = { recipientExternalId: "1", text: "hi", lastInboundAt: hoursAgo(1) };

    expect(checkMetaMessage(messenger, base, now)).toBeNull();
    expect(checkMetaMessage(messenger, { ...base, lastInboundAt: new Date(hoursAgo(24).getTime() + 1) }, now)).toBeNull();
    expect(checkMetaMessage(messenger, { ...base, lastInboundAt: hoursAgo(24) }, now)?.code).toBe("outside_reply_window");
    expect(checkMetaMessage(messenger, { ...base, lastInboundAt: null }, now)?.code).toBe("outside_reply_window");
    // The human-agent extension is not built (its request format is unverified).
    expect(checkMetaMessage(messenger, { ...base, lastInboundAt: hoursAgo(48), humanAgent: true }, now)?.code).toBe("not_supported");

    expect(checkMetaMessage(messenger, { ...base, text: "x".repeat(2000) }, now)).toBeNull();
    expect(checkMetaMessage(messenger, { ...base, text: "x".repeat(2001) }, now)?.code).toBe("message_too_long");
    expect(checkMetaMessage(messenger, { ...base, text: "   " }, now)?.code).toBe("message_empty");
    // Instagram counts bytes: 500 two-byte characters fit, 501 do not.
    expect(checkMetaMessage(instagram, { ...base, text: "é".repeat(500) }, now)).toBeNull();
    expect(checkMetaMessage(instagram, { ...base, text: "é".repeat(501) }, now)?.code).toBe("message_too_long");
  });
});

describe("helpers", () => {
  it("parses platform dates and numbers", () => {
    expect(parseDate("2026-11-29T12:00:00+0000")).toEqual(new Date("2026-11-29T12:00:00Z"));
    expect(parseDate("2026-11-29T12:00:00Z")).toEqual(new Date("2026-11-29T12:00:00Z"));
    expect(parseDate(1795953600000)).toEqual(new Date(1795953600000));
    expect(parseDate("nope")).toBeNull();
    expect(parseDate(undefined)).toBeNull();
    expect(toNumberOrNull("1500")).toBe(1500);
    expect(toNumberOrNull(3)).toBe(3);
    expect(toNumberOrNull("abc")).toBeNull();
    expect(toNumberOrNull(undefined)).toBeNull();
    expect(utcDays(new Date("2026-11-27T10:00:00Z"), new Date("2026-11-29T00:00:00Z")).map((day) => day.toISOString())).toEqual([
      "2026-11-27T00:00:00.000Z",
      "2026-11-28T00:00:00.000Z",
    ]);
  });

  it("counts characters, hashtags and mentions", () => {
    expect(codePointLength("a😀b")).toBe(3);
    expect(countHashtags("#one two #three, not#four #5")).toBe(3);
    expect(countMentions("@one hi @two.three mail me@example.com")).toBe(2);
  });
});

describe("API version sunset dates", () => {
  // docs/TESTING_STRATEGY.md: fail 60 days before a version stops working, so it is reviewed in time.
  const reviewDeadline = (sunset: string) => new Date(new Date(sunset).getTime() - 60 * 86_400_000);

  it("LinkedIn default version is not within 60 days of its sunset", () => {
    expect(Date.now()).toBeLessThan(reviewDeadline(LINKEDIN_DEFAULT_API_VERSION_SUNSET).getTime());
  });

  it("Meta Graph default version is not within 60 days of its sunset", () => {
    if (META_GRAPH_VERSION_SUNSET === null) return; // Meta has not published an end date for it yet.
    expect(Date.now()).toBeLessThan(reviewDeadline(META_GRAPH_VERSION_SUNSET).getTime());
  });
});
