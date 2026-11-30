// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  createClient: vi.fn(),
  logActivity: vi.fn(),
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("@/lib/dal/session", () => ({
  getSession: mocks.getSession,
  requireSession: vi.fn(),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.createClient }));
vi.mock("@/lib/audit/log", () => ({ logActivity: mocks.logActivity }));
vi.mock("@/lib/logger", () => ({ logger: mocks.logger }));

import { fakeSupabase, TEST_IDS } from "@/features/workspaces/test-support";

import { changePasswordAction, updateNotificationSettingsAction } from "./actions";
import {
  changePasswordSchema,
  DEFAULT_NOTIFICATION_SETTINGS,
  isNotificationEnabled,
  notificationCategoryOf,
  parseNotificationSettings,
  serializeNotificationSettings,
  updateNotificationSettingsSchema,
  type NotificationSettings,
} from "./schemas";

const USER = { id: TEST_IDS.user, email: "owner@acme.test", aal: "aal1" };

const SETTINGS: NotificationSettings = {
  publishing: { inApp: true, email: false },
  approvals: { inApp: true, email: true },
  accounts: { inApp: true, email: true },
  team: { inApp: false, email: false },
  limits: { inApp: true, email: false },
};

const STORED = {
  publishing: { in_app: true, email: false },
  approvals: { in_app: true, email: true },
  accounts: { in_app: true, email: true },
  team: { in_app: false, email: false },
  limits: { in_app: true, email: false },
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSession.mockResolvedValue(USER);
  mocks.logActivity.mockResolvedValue(true);
});

describe("notification settings schema", () => {
  it("accepts both switches of every category", () => {
    expect(updateNotificationSettingsSchema.safeParse({ settings: SETTINGS }).success).toBe(true);
  });

  it.each([
    ["no settings", {}],
    ["a missing category", { settings: { ...SETTINGS, team: undefined } }],
    ["a missing switch", { settings: { ...SETTINGS, team: { inApp: true } } }],
    ["a switch that is not a boolean", { settings: { ...SETTINGS, team: { inApp: "yes", email: false } } }],
    ["an unknown category", { settings: { ...SETTINGS, marketing: { inApp: true, email: true } } }],
    ["an unknown channel", { settings: { ...SETTINGS, team: { inApp: true, email: true, sms: true } } }],
    ["an extra top-level key", { settings: SETTINGS, userId: TEST_IDS.otherUser }],
  ])("refuses %s", (_label, input) => {
    expect(updateNotificationSettingsSchema.safeParse(input).success).toBe(false);
  });

  it("reads the stored value and fills what was never saved with the defaults", () => {
    expect(parseNotificationSettings({})).toEqual(DEFAULT_NOTIFICATION_SETTINGS);
    expect(parseNotificationSettings(null)).toEqual(DEFAULT_NOTIFICATION_SETTINGS);
    expect(parseNotificationSettings("on")).toEqual(DEFAULT_NOTIFICATION_SETTINGS);
    expect(parseNotificationSettings(STORED)).toEqual(SETTINGS);
    expect(
      parseNotificationSettings({ team: { in_app: false }, publishing: { email: "no" }, limits: 3 }),
    ).toEqual({
      ...DEFAULT_NOTIFICATION_SETTINGS,
      team: { inApp: false, email: true },
    });
  });

  it("does not let a stored value change the defaults object", () => {
    parseNotificationSettings(STORED);
    expect(DEFAULT_NOTIFICATION_SETTINGS.team).toEqual({ inApp: true, email: true });
  });

  it("serialises to the stored shape and back", () => {
    expect(serializeNotificationSettings(SETTINGS)).toEqual(STORED);
    expect(parseNotificationSettings(serializeNotificationSettings(SETTINGS))).toEqual(SETTINGS);
  });

  it("finds the category of a notification type", () => {
    expect(notificationCategoryOf("post_failed")).toBe("publishing");
    expect(notificationCategoryOf("approval_requested")).toBe("approvals");
    expect(notificationCategoryOf("account_needs_reauth")).toBe("accounts");
    expect(notificationCategoryOf("member.role_changed")).toBe("team");
    expect(notificationCategoryOf("workspace.ownership_transferred")).toBe("team");
    expect(notificationCategoryOf("limit_reached")).toBe("limits");
    expect(notificationCategoryOf("something_new")).toBeNull();
  });

  it("delivers by default and respects a switch that is off", () => {
    expect(isNotificationEnabled({}, "post_failed", "email")).toBe(true);
    expect(isNotificationEnabled(STORED, "post_failed", "email")).toBe(false);
    expect(isNotificationEnabled(STORED, "post_failed", "inApp")).toBe(true);
    expect(isNotificationEnabled(STORED, "member.role_changed", "inApp")).toBe(false);
    // A type no category covers is never silenced.
    expect(isNotificationEnabled(STORED, "something_new", "email")).toBe(true);
  });
});

describe("updateNotificationSettingsAction", () => {
  it("refuses a signed-out caller before touching the database", async () => {
    mocks.getSession.mockResolvedValue(null);

    expect(await updateNotificationSettingsAction({ settings: SETTINGS })).toMatchObject({
      ok: false,
      error: { code: "UNAUTHENTICATED" },
    });
    expect(mocks.createClient).not.toHaveBeenCalled();
  });

  it.each([
    ["nothing", undefined],
    ["a string", "all-on"],
    ["a missing category", { settings: { publishing: { inApp: true, email: true } } }],
    ["a value that is not a boolean", { settings: { ...SETTINGS, team: { inApp: 1, email: 0 } } }],
    ["an unknown category", { settings: { ...SETTINGS, other: { inApp: true, email: true } } }],
  ])("refuses %s as invalid input", async (_label, input) => {
    expect(await updateNotificationSettingsAction(input)).toMatchObject({
      ok: false,
      error: { code: "VALIDATION" },
    });
    expect(mocks.createClient).not.toHaveBeenCalled();
  });

  it("saves to the row of the session user only, in the stored shape", async () => {
    const supabase = fakeSupabase({ profiles: { data: { notification_settings: STORED } } });
    mocks.createClient.mockResolvedValue(supabase.client);

    const result = await updateNotificationSettingsAction({ settings: SETTINGS });

    expect(result).toEqual({ ok: true, data: SETTINGS });
    const [query] = supabase.queriesFor("profiles");
    expect(query?.argsOf("update")).toEqual([{ notification_settings: STORED }]);
    expect(query?.has("eq", "id", TEST_IDS.user)).toBe(true);
  });

  it("answers NOT_FOUND when the profile row is missing", async () => {
    const supabase = fakeSupabase({ profiles: { data: null } });
    mocks.createClient.mockResolvedValue(supabase.client);

    expect(await updateNotificationSettingsAction({ settings: SETTINGS })).toMatchObject({
      error: { code: "NOT_FOUND" },
    });
  });

  it("hides the database error text", async () => {
    const supabase = fakeSupabase({
      profiles: { error: { message: "permission denied for table profiles", code: "42501" } },
    });
    mocks.createClient.mockResolvedValue(supabase.client);

    const result = await updateNotificationSettingsAction({ settings: SETTINGS });

    expect(result).toMatchObject({ ok: false, error: { code: "INTERNAL" } });
    if (!result.ok) expect(result.error.message).not.toContain("permission denied");
  });
});

describe("changePasswordSchema", () => {
  it("accepts a long password typed twice", () => {
    const input = { password: "correct horse battery", confirmPassword: "correct horse battery" };
    expect(changePasswordSchema.safeParse(input).success).toBe(true);
  });

  it.each([
    ["a short password", { password: "short", confirmPassword: "short" }],
    ["two different passwords", { password: "correct horse battery", confirmPassword: "correct horse" }],
    ["a missing confirmation", { password: "correct horse battery" }],
  ])("refuses %s", (_label, input) => {
    expect(changePasswordSchema.safeParse(input).success).toBe(false);
  });
});

describe("changePasswordAction", () => {
  const input = { password: "correct horse battery", confirmPassword: "correct horse battery" };

  function authClient(updateError: unknown = null, signOutError: unknown = null) {
    const auth = {
      updateUser: vi.fn().mockResolvedValue({ error: updateError }),
      signOut: vi.fn().mockResolvedValue({ error: signOutError }),
    };
    mocks.createClient.mockResolvedValue({ auth });
    return auth;
  }

  it("refuses a signed-out caller", async () => {
    mocks.getSession.mockResolvedValue(null);
    const auth = authClient();

    expect(await changePasswordAction(input)).toMatchObject({ error: { code: "UNAUTHENTICATED" } });
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it("refuses invalid input with field errors", async () => {
    const auth = authClient();

    const result = await changePasswordAction({ password: "correct horse battery", confirmPassword: "x" });

    expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    if (!result.ok) expect(result.error.fieldErrors?.confirmPassword).toBeDefined();
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it("changes the password, ends the other sessions and writes an audit entry", async () => {
    const auth = authClient();

    expect(await changePasswordAction(input)).toEqual({ ok: true, data: undefined });

    expect(auth.updateUser).toHaveBeenCalledWith({ password: input.password });
    expect(auth.signOut).toHaveBeenCalledWith({ scope: "others" });
    expect(mocks.logActivity).toHaveBeenCalledWith(
      { workspaceId: null, actorId: TEST_IDS.user, actorType: "user" },
      "auth.password_changed",
      { type: "profile", id: TEST_IDS.user },
      { other_sessions_ended: true },
    );
    // The password is never logged or audited.
    expect(JSON.stringify([mocks.logActivity.mock.calls, mocks.logger.warn.mock.calls])).not.toContain(
      input.password,
    );
  });

  it.each([
    ["same_password", 422, "VALIDATION"],
    ["weak_password", 422, "VALIDATION"],
    ["over_request_rate_limit", 429, "RATE_LIMITED"],
    ["session_not_found", 403, "UNAUTHENTICATED"],
    ["unexpected_failure", 500, "INTERNAL"],
  ])("maps the auth error %s", async (code, status, expected) => {
    const auth = authClient({ code, status, name: "AuthApiError", message: "raw provider text" });

    const result = await changePasswordAction(input);

    expect(result).toMatchObject({ ok: false, error: { code: expected } });
    if (!result.ok) expect(result.error.message).not.toContain("raw provider text");
    expect(auth.signOut).not.toHaveBeenCalled();
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });
});
