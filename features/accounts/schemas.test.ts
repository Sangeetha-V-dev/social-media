import { describe, expect, it } from "vitest";

import { summariseCapabilities } from "./capability-summary";
import {
  accountCapabilitiesSchema,
  completeAccountSelectionSchema,
  disconnectAccountSchema,
  MAX_SELECTED_ACCOUNTS,
  metaDataDeletionSchema,
  oauthCallbackQuerySchema,
  renameAccountSchema,
  startConnectSchema,
} from "./schemas";
import { CONNECT_ERROR_CODES, CONNECT_ERROR_MESSAGES, isConnectErrorCode } from "./types";

const UUID = "f0000000-0000-4000-8000-000000000001";

describe("startConnectSchema", () => {
  it("accepts a known platform, with or without an account to reconnect", () => {
    expect(startConnectSchema.safeParse({ workspaceSlug: "acme", platform: "youtube" }).success).toBe(true);
    expect(
      startConnectSchema.safeParse({ workspaceSlug: "acme", platform: "facebook", reconnectAccountId: UUID }).success,
    ).toBe(true);
  });

  it.each([
    { workspaceSlug: "acme", platform: "myspace" },
    { workspaceSlug: "acme" },
    { workspaceSlug: "Not A Slug", platform: "facebook" },
    { workspaceSlug: "acme", platform: "facebook", reconnectAccountId: "abc" },
  ])("rejects %j", (input) => {
    expect(startConnectSchema.safeParse(input).success).toBe(false);
  });
});

describe("completeAccountSelectionSchema", () => {
  const base = { workspaceSlug: "acme", stateId: UUID };

  it("accepts platform ids of every shape the adapters produce", () => {
    const result = completeAccountSelectionSchema.safeParse({
      ...base,
      externalAccountIds: ["100000000000001", "urn:li:person:fakeMember01", "UCfake-00_0001"],
    });
    expect(result.success).toBe(true);
  });

  it("rejects an empty choice, duplicates, too many and odd characters", () => {
    const many = Array.from({ length: MAX_SELECTED_ACCOUNTS + 1 }, (_, index) => `id${index}`);
    for (const externalAccountIds of [[], ["1", "1"], many, ["a b"], ["<script>"], [""]]) {
      expect(completeAccountSelectionSchema.safeParse({ ...base, externalAccountIds }).success).toBe(false);
    }
  });

  it("rejects a pending id that is not a UUID", () => {
    expect(
      completeAccountSelectionSchema.safeParse({ workspaceSlug: "acme", stateId: "1", externalAccountIds: ["1"] }).success,
    ).toBe(false);
  });
});

describe("renameAccountSchema and disconnectAccountSchema", () => {
  it("trims the name and limits its length", () => {
    const parsed = renameAccountSchema.parse({ workspaceSlug: "acme", accountId: UUID, displayName: "  Shop  " });
    expect(parsed.displayName).toBe("Shop");
    expect(renameAccountSchema.safeParse({ workspaceSlug: "acme", accountId: UUID, displayName: " " }).success).toBe(false);
    expect(
      renameAccountSchema.safeParse({ workspaceSlug: "acme", accountId: UUID, displayName: "x".repeat(101) }).success,
    ).toBe(false);
  });

  it("requires a UUID account id", () => {
    expect(disconnectAccountSchema.safeParse({ workspaceSlug: "acme", accountId: UUID }).success).toBe(true);
    expect(disconnectAccountSchema.safeParse({ workspaceSlug: "acme", accountId: "42" }).success).toBe(false);
  });
});

describe("oauthCallbackQuerySchema", () => {
  const state = "s".repeat(43);

  it("accepts code + state and error + state", () => {
    expect(oauthCallbackQuerySchema.safeParse({ state, code: "abc" }).success).toBe(true);
    expect(oauthCallbackQuerySchema.safeParse({ state, error: "access_denied" }).success).toBe(true);
  });

  it("rejects a missing or short state and a query with neither code nor error", () => {
    expect(oauthCallbackQuerySchema.safeParse({ code: "abc" }).success).toBe(false);
    expect(oauthCallbackQuerySchema.safeParse({ state: "short", code: "abc" }).success).toBe(false);
    expect(oauthCallbackQuerySchema.safeParse({ state }).success).toBe(false);
    expect(oauthCallbackQuerySchema.safeParse({ state, code: "" }).success).toBe(false);
  });
});

describe("metaDataDeletionSchema", () => {
  it("needs a signed_request of a sane length", () => {
    expect(metaDataDeletionSchema.safeParse({ signed_request: "abcdefgh.ijklmnop" }).success).toBe(true);
    expect(metaDataDeletionSchema.safeParse({ signed_request: null }).success).toBe(false);
    expect(metaDataDeletionSchema.safeParse({ signed_request: "x".repeat(9000) }).success).toBe(false);
  });
});

describe("connect error codes", () => {
  it("has a message for every code and refuses unknown codes", () => {
    for (const code of CONNECT_ERROR_CODES) {
      expect(CONNECT_ERROR_MESSAGES[code].title.length).toBeGreaterThan(0);
      expect(isConnectErrorCode(code)).toBe(true);
    }
    expect(isConnectErrorCode("<img src=x>")).toBe(false);
    expect(isConnectErrorCode(undefined)).toBe(false);
  });
});

describe("summariseCapabilities", () => {
  const capabilities = accountCapabilitiesSchema.parse({
    publish: { text: false, image: true, video: true, carousel: true, story: true, poll: false, link: false },
    comments: { read: true, reply: true, hide: true, delete: true },
    messaging: { read: true, send: true, replyWindowHours: 24 },
    analytics: { account: true, post: true },
    webhooks: true,
    limits: { maxTextLength: 2200, maxMedia: 20, maxHashtags: 30 },
  });

  it("says what works, what does not and the limits, from the matrix only", () => {
    const summary = summariseCapabilities(capabilities);
    expect(summary.supported).toContain("Publish photos, videos, posts with several photos and stories");
    expect(summary.notSupported).toContain("Text posts, link posts and polls");
    expect(summary.limits).toContain("Up to 2,200 characters of text per post.");
    expect(summary.limits).toContain("Up to 30 hashtags per post.");
    expect(summary.limits.join(" ")).toContain("within 24 hours");
  });

  it("lists everything as not available when nothing was granted", () => {
    const none = accountCapabilitiesSchema.parse({
      publish: { text: false, image: false, video: false, carousel: false, story: false, poll: false, link: false },
      comments: { read: false, reply: false, hide: false, delete: false },
      messaging: { read: false, send: false, replyWindowHours: null },
      analytics: { account: false, post: false },
      webhooks: false,
      limits: { maxTextLength: 3000, maxMedia: 20 },
    });
    const summary = summariseCapabilities(none);
    expect(summary.supported).toEqual([]);
    expect(summary.notSupported).toEqual(["Publishing", "Comments", "Direct messages", "Statistics"]);
    expect(summary.limits).toEqual([]);
  });
});
