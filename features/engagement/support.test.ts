import { describe, expect, it } from "vitest";

import { SocialApiError } from "@/lib/social/errors";

import { resolveEngagementCapabilities } from "./capabilities";
import { decodeCursor, encodeCursor, keysetAfter } from "./cursor";
import { buildMessagePreview, syntheticConversationId } from "./ingest";
import { describePlatformError } from "./platform-errors";

describe("resolveEngagementCapabilities", () => {
  it("allows everything Facebook offers when nothing is stored", () => {
    const capabilities = resolveEngagementCapabilities("facebook", {});
    expect(capabilities.comments).toEqual({
      read: { allowed: true, reason: null },
      reply: { allowed: true, reason: null },
      hide: { allowed: true, reason: null },
      delete: { allowed: true, reason: null },
    });
    expect(capabilities.messaging.send.allowed).toBe(true);
    expect(capabilities.messaging.replyWindowHours).toBe(24);
  });

  it("disables hiding on LinkedIn with the reason, and keeps delete", () => {
    const { comments } = resolveEngagementCapabilities("linkedin", {});
    expect(comments.hide.allowed).toBe(false);
    expect(comments.hide.reason).toContain("LinkedIn has no way to hide a comment");
    expect(comments.delete.allowed).toBe(true);
    expect(comments.reply.allowed).toBe(true);
  });

  it.each(["youtube", "linkedin"] as const)("has no messaging on %s, with a reason", (platform) => {
    const { messaging } = resolveEngagementCapabilities(platform, {});
    expect(messaging.read.allowed).toBe(false);
    expect(messaging.send.allowed).toBe(false);
    expect(messaging.send.reason).toBeTruthy();
    expect(messaging.replyWindowHours).toBeNull();
  });

  it("has nothing on a platform without an adapter", () => {
    const capabilities = resolveEngagementCapabilities("pinterest", { comments: true, messaging: true });
    expect(capabilities.comments.reply.allowed).toBe(false);
    expect(capabilities.messaging.send.allowed).toBe(false);
  });

  it.each([
    ["the flat shape", { comments: false }],
    ["the adapter shape", { comments: { read: true, reply: false, hide: false, delete: false } }],
  ])("lets the stored capabilities switch comment actions off: %s", (_label, stored) => {
    const { comments } = resolveEngagementCapabilities("facebook", stored);
    expect(comments.reply.allowed).toBe(false);
    expect(comments.reply.reason).toContain("Reconnect it and accept the comment permissions");
  });

  it("never lets the stored capabilities switch something on", () => {
    const stored = { comments: { hide: true }, messaging: { send: true, read: true } };
    expect(resolveEngagementCapabilities("linkedin", stored).comments.hide.allowed).toBe(false);
    expect(resolveEngagementCapabilities("youtube", stored).messaging.send.allowed).toBe(false);
  });

  it.each([null, "x", 7, [], { comments: "no" }])("reads an unexpected stored value (%j) as 'no restriction'", (stored) => {
    expect(resolveEngagementCapabilities("instagram", stored).comments.reply.allowed).toBe(true);
  });
});

describe("keyset cursor", () => {
  const ID = "c0000000-0000-4000-8000-000000000001";

  it("round-trips a timestamp and an id, normalising the timestamp", () => {
    const cursor = encodeCursor("2026-11-29T12:00:00+00:00", ID);
    expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeCursor(cursor)).toEqual({ at: "2026-11-29T12:00:00.000Z", id: ID });
  });

  it.each([
    ["nothing", null],
    ["an empty string", ""],
    ["text that is not base64 JSON", "not-a-cursor"],
    ["a forged id", Buffer.from(JSON.stringify({ at: "2026-11-29T12:00:00.000Z", id: "1),id.neq.(x" })).toString("base64url")],
    ["a forged timestamp", Buffer.from(JSON.stringify({ at: '2026",id.neq."x', id: ID })).toString("base64url")],
  ])("gives null for %s", (_label, value) => {
    expect(decodeCursor(value)).toBeNull();
  });

  it("refuses to encode an invalid date", () => {
    expect(encodeCursor("yesterday", ID)).toBeNull();
  });

  it("builds the 'rows after' filter", () => {
    expect(keysetAfter("platform_created_at", { at: "2026-11-29T12:00:00.000Z", id: ID })).toBe(
      `platform_created_at.lt."2026-11-29T12:00:00.000Z",and(platform_created_at.eq."2026-11-29T12:00:00.000Z",id.lt.${ID})`,
    );
  });
});

describe("message preview", () => {
  it("collapses white space and keeps short text", () => {
    expect(buildMessagePreview({ body: "  Hello\n\nthere  ", messageType: "text" })).toBe("Hello there");
  });

  it("cuts at 140 characters, counting an emoji as one", () => {
    const preview = buildMessagePreview({ body: "😀".repeat(200), messageType: "text" });
    expect(Array.from(preview)).toHaveLength(140);
    expect(preview.endsWith("…")).toBe(true);
  });

  it("names the kind of attachment when there is no text", () => {
    expect(buildMessagePreview({ body: null, messageType: "image" })).toBe("[Image]");
    expect(buildMessagePreview({ body: "   ", messageType: "audio" })).toBe("[Audio message]");
  });

  it("builds a stable key for a conversation known only by the person", () => {
    expect(syntheticConversationId("600000000000001")).toBe("participant:600000000000001");
  });
});

describe("describePlatformError", () => {
  it("never repeats the platform's own text", () => {
    const failure = describePlatformError(
      new SocialApiError({ category: "validation", platform: "instagram", message: "(#100) Invalid parameter foo=bar" }),
      "instagram",
      "reply",
    );
    expect(failure.code).toBe("PLATFORM_ERROR");
    expect(failure.message).toContain("Instagram");
    expect(failure.message).not.toContain("#100");
  });

  it("maps the adapter's own refusals to the matching result code", () => {
    const error = (code: string) => new SocialApiError({ category: "validation", platform: "instagram", code, message: "x" });
    expect(describePlatformError(error("outside_reply_window"), "instagram", "message").code).toBe("CONFLICT");
    expect(describePlatformError(error("not_supported"), "instagram", "hide").code).toBe("NOT_SUPPORTED");
    expect(describePlatformError(error("platform_disabled"), "instagram", "reply").code).toBe("NOT_SUPPORTED");
    const tooLong = describePlatformError(error("message_too_long"), "instagram", "message");
    expect(tooLong.code).toBe("VALIDATION");
    expect(tooLong.message).toContain("1,000 bytes");
  });

  it("gives a generic, safe message for something that is not a platform error", () => {
    const failure = describePlatformError(new Error("ECONNRESET 10.0.0.1"), "youtube", "delete");
    expect(failure.code).toBe("PLATFORM_ERROR");
    expect(failure.message).toContain("YouTube");
    expect(failure.message).not.toContain("ECONNRESET");
  });
});
