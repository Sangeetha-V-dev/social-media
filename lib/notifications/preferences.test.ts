import { describe, expect, it } from "vitest";

import {
  ALWAYS_DELIVERED_NOTIFICATIONS,
  DEFAULT_NOTIFICATION_SETTINGS,
  isAlwaysDeliveredNotification,
  isNotificationEnabled,
  notificationCategoryOf,
  parseNotificationSettings,
  resolveNotificationChannels,
} from "./preferences";

const ALL_OFF = {
  publishing: { in_app: false, email: false },
  approvals: { in_app: false, email: false },
  accounts: { in_app: false, email: false },
  team: { in_app: false, email: false },
  limits: { in_app: false, email: false },
};

describe("notification preferences", () => {
  it("applies the stored switch of the type's category, per channel", () => {
    const stored = { publishing: { in_app: false, email: true } };
    expect(resolveNotificationChannels(stored, "post.failed")).toEqual({ inApp: false, email: true });
    expect(resolveNotificationChannels(stored, "post_published")).toEqual({ inApp: false, email: true });
    expect(resolveNotificationChannels(stored, "limit_reached")).toEqual({ inApp: true, email: true });
  });

  it("always delivers a type no category covers", () => {
    expect(notificationCategoryOf("comment.assigned")).toBeNull();
    expect(resolveNotificationChannels(ALL_OFF, "comment.assigned")).toEqual({ inApp: true, email: true });
  });

  it.each(["account.needs_reauth", "account_needs_reauth", "invitation.received", "invitation.revoked"])(
    "never lets %s be switched off, on either channel",
    (type) => {
      expect(isAlwaysDeliveredNotification(type)).toBe(true);
      expect(isNotificationEnabled(ALL_OFF, type, "inApp")).toBe(true);
      expect(isNotificationEnabled(ALL_OFF, type, "email")).toBe(true);
    },
  );

  it("keeps the never-off list short: the rest of the same categories follows the switches", () => {
    expect(ALWAYS_DELIVERED_NOTIFICATIONS).toEqual({
      types: ["account.needs_reauth", "account_needs_reauth"],
      prefixes: ["invitation."],
    });
    for (const type of ["account.expiring_soon", "member.role_changed", "workspace.ownership_transferred", "invite_accepted"]) {
      expect(isAlwaysDeliveredNotification(type)).toBe(false);
      expect(resolveNotificationChannels(ALL_OFF, type)).toEqual({ inApp: false, email: false });
    }
  });

  it.each([
    ["null", null],
    ["undefined", undefined],
    ["a string", "everything off"],
    ["a number", 0],
    ["an array", [{ in_app: false }]],
    ["categories that are not objects", { publishing: false, team: "off" }],
    ["switches that are not booleans", { publishing: { in_app: "false", email: null } }],
    ["unknown categories only", { marketing: { in_app: false, email: false } }],
  ])("falls back to the defaults for %s", (_label, stored) => {
    expect(parseNotificationSettings(stored)).toEqual(DEFAULT_NOTIFICATION_SETTINGS);
    expect(isNotificationEnabled(stored, "post.failed", "inApp")).toBe(true);
    expect(isNotificationEnabled(stored, "post.failed", "email")).toBe(true);
  });

  it("never hands out the shared default object", () => {
    const parsed = parseNotificationSettings({});
    parsed.publishing.email = false;
    expect(DEFAULT_NOTIFICATION_SETTINGS.publishing.email).toBe(true);
  });
});
