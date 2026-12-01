// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

import type { PublishInput, ValidationIssue } from "@/lib/social/types";

import {
  platformsWithErrors,
  sanitizePlatformOptions,
  validateTarget,
  validateTargets,
  type AdapterResolver,
  type ValidationMedia,
  type ValidationTarget,
} from "./validation";

const FB = "aaaaaaaa-0000-4000-8000-0000000000a1";
const LI = "aaaaaaaa-0000-4000-8000-0000000000a2";

function image(assetId: string, overrides: Partial<ValidationMedia> = {}): ValidationMedia {
  return {
    assetId,
    kind: "image",
    mimeType: "image/jpeg",
    sizeBytes: 1000,
    width: 1080,
    height: 1080,
    durationMs: null,
    altText: null,
    ...overrides,
  };
}

function target(overrides: Partial<ValidationTarget> = {}): ValidationTarget {
  return {
    accountId: FB,
    platform: "facebook",
    accountName: "Acme Page",
    accountStatus: "active",
    text: "Hello",
    linkUrl: null,
    media: [],
    options: {},
    ...overrides,
  };
}

const error = (code: string, field = "text"): ValidationIssue => ({ code, field, message: `${code} message`, severity: "error" });
const warning = (code: string, field = "text"): ValidationIssue => ({
  code,
  field,
  message: `${code} message`,
  severity: "warning",
});

/** A resolver whose adapters return the configured issues and record what they were given. */
function fakeAdapters(issues: Partial<Record<string, ValidationIssue[]>> = {}) {
  const seen: Array<{ platform: string; input: PublishInput }> = [];
  const resolve: AdapterResolver = (platform) => ({
    validatePost(input) {
      seen.push({ platform, input });
      return issues[platform] ?? [];
    },
  });
  return { resolve, seen };
}

describe("validateTargets", () => {
  it("reports that no account is selected", () => {
    const result = validateTargets([], fakeAdapters().resolve);
    expect(result.hasErrors).toBe(true);
    expect(result.postIssues).toEqual([expect.objectContaining({ code: "no_accounts", severity: "error", field: "accounts" })]);
    expect(result.variants).toEqual([]);
  });

  it("returns one issue list per account, named by platform", () => {
    const { resolve } = fakeAdapters({ linkedin: [error("text_too_long")] });
    const result = validateTargets(
      [target(), target({ accountId: LI, platform: "linkedin", accountName: "Acme on LinkedIn" })],
      resolve,
    );

    expect(result.variants).toEqual([
      { accountId: FB, platform: "facebook", accountName: "Acme Page", issues: [] },
      {
        accountId: LI,
        platform: "linkedin",
        accountName: "Acme on LinkedIn",
        issues: [{ code: "text_too_long", field: "text", message: "text_too_long message", severity: "error" }],
      },
    ]);
    expect(result.hasErrors).toBe(true);
    expect(platformsWithErrors(result)).toEqual(["LinkedIn"]);
  });

  it("does not block on warnings", () => {
    const { resolve } = fakeAdapters({ facebook: [warning("link_ignored", "linkUrl")] });
    const result = validateTargets([target()], resolve);
    expect(result.hasErrors).toBe(false);
    expect(result.variants[0]?.issues).toHaveLength(1);
    expect(platformsWithErrors(result)).toEqual([]);
  });

  it("lists errors before warnings and keeps the documented limit", () => {
    const { resolve } = fakeAdapters({
      facebook: [warning("w1"), { ...error("too_many_media", "media"), limit: 10 }, warning("w2"), error("e2")],
    });
    const issues = validateTargets([target()], resolve).variants[0]?.issues ?? [];
    expect(issues.map((issue) => issue.code)).toEqual(["too_many_media", "e2", "w1", "w2"]);
    expect(issues[0]).toMatchObject({ limit: 10 });
  });

  it("gives each adapter the text, link, options and file facts of its own account", () => {
    const { resolve, seen } = fakeAdapters();
    validateTargets(
      [
        target({ text: "Shared", linkUrl: "https://example.test", media: [image("asset-1", { altText: "A cat" })] }),
        target({ accountId: LI, platform: "linkedin", text: "For LinkedIn", options: { articleTitle: "Title" } }),
      ],
      resolve,
    );

    expect(seen.map((call) => [call.platform, call.input.text])).toEqual([
      ["facebook", "Shared"],
      ["linkedin", "For LinkedIn"],
    ]);
    expect(seen[0]?.input).toMatchObject({
      linkUrl: "https://example.test",
      media: [{ kind: "image", mimeType: "image/jpeg", sizeBytes: 1000, width: 1080, height: 1080, altText: "A cat" }],
    });
    // A placeholder HTTPS address stands in for the signed URL that exists only at publish time.
    expect(seen[0]?.input.media[0]?.url).toMatch(/^https:\/\//);
    expect(seen[1]?.input.options).toEqual({ articleTitle: "Title" });
  });

  it("reports a platform that has no adapter here as an error instead of throwing", () => {
    const resolve: AdapterResolver = vi.fn(() => {
      throw new Error("platform_not_supported");
    });
    const result = validateTargets([target({ platform: "pinterest", accountName: "Board" })], resolve);
    expect(result.hasErrors).toBe(true);
    expect(result.variants[0]?.issues).toEqual([
      expect.objectContaining({ code: "platform_not_available", severity: "error", message: expect.stringContaining("Pinterest") }),
    ]);
  });
});

describe("validateTarget", () => {
  it("warns when the account needs reconnecting and blocks a disconnected one", () => {
    const { resolve } = fakeAdapters();
    expect(validateTarget(target({ accountStatus: "needs_reauth" }), resolve).issues).toEqual([
      expect.objectContaining({ code: "account_needs_reconnecting", severity: "warning" }),
    ]);
    expect(validateTarget(target({ accountStatus: "disconnected" }), resolve).issues).toEqual([
      expect.objectContaining({ code: "account_disconnected", severity: "error" }),
    ]);
  });

  it("asks for alt text only where the platform publishes it", () => {
    const { resolve } = fakeAdapters();
    const media = [image("a"), image("b", { altText: "Described" }), image("v", { kind: "video", mimeType: "video/mp4" })];

    expect(validateTarget(target({ platform: "facebook", media }), resolve).issues).toEqual([]);
    expect(validateTarget(target({ platform: "linkedin", media }), resolve).issues).toEqual([
      expect.objectContaining({ code: "alt_text_missing", severity: "warning", field: "media" }),
    ]);
    expect(
      validateTarget(target({ platform: "instagram", media: [image("b", { altText: "Described" })] }), resolve).issues,
    ).toEqual([]);
  });
});

describe("with the real adapters", () => {
  it("names the Instagram rule that a text-only post breaks", async () => {
    const { instagramAdapter } = await import("@/lib/social/instagram");
    const { facebookAdapter } = await import("@/lib/social/facebook");
    const resolve: AdapterResolver = (platform) => (platform === "instagram" ? instagramAdapter : facebookAdapter);

    const result = validateTargets([target(), target({ accountId: LI, platform: "instagram", accountName: "@acme" })], resolve);
    expect(result.variants[0]?.issues).toEqual([]);
    expect(result.variants[1]?.issues.map((issue) => issue.code)).toEqual(["media_required"]);
    expect(platformsWithErrors(result)).toEqual(["Instagram"]);
  });

  it("requires a title for a LinkedIn link post", async () => {
    const { linkedinAdapter } = await import("@/lib/social/linkedin");
    const resolve: AdapterResolver = () => linkedinAdapter;
    const linkPost = target({ platform: "linkedin", linkUrl: "https://example.test/article" });

    expect(validateTargets([linkPost], resolve).hasErrors).toBe(true);
    expect(validateTargets([{ ...linkPost, options: { articleTitle: "Read this" } }], resolve).hasErrors).toBe(false);
  });

  it("does not fail an attached file for its placeholder address", async () => {
    const { facebookAdapter } = await import("@/lib/social/facebook");
    const result = validateTargets([target({ media: [image("a")] })], () => facebookAdapter);
    expect(result.variants[0]?.issues.map((issue) => issue.code)).not.toContain("media_url_not_public");
    expect(result.hasErrors).toBe(false);
  });
});

describe("sanitizePlatformOptions", () => {
  it("keeps only the keys the platform's option schema knows", () => {
    expect(
      sanitizePlatformOptions("youtube", {
        title: "My video",
        privacyStatus: "unlisted",
        tags: ["a", 5, "b"],
        notifySubscribers: false,
        isAdmin: true,
        __proto__: { polluted: true },
        nested: { any: "thing" },
      }),
    ).toEqual({ title: "My video", privacyStatus: "unlisted", tags: ["a", "b"], notifySubscribers: false });
  });

  it("drops values that are not plain text, numbers, booleans or text lists", () => {
    expect(sanitizePlatformOptions("linkedin", { articleTitle: { $ne: null }, visibility: "PUBLIC", articleDescription: "" })).toEqual({
      visibility: "PUBLIC",
    });
  });

  it("stores nothing for a platform without an option schema", () => {
    expect(sanitizePlatformOptions("reddit", { subreddit: "test" })).toEqual({});
  });

  it("cuts very long text", () => {
    const cleaned = sanitizePlatformOptions("facebook", { title: "x".repeat(20_000) });
    expect(String(cleaned.title)).toHaveLength(5000);
  });
});
