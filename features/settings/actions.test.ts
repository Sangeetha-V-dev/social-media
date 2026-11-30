// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  createClient: vi.fn(),
  createPasswordCheckClient: vi.fn(),
  rateLimit: vi.fn(),
  logActivity: vi.fn(),
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("@/lib/dal/session", () => ({
  getSession: mocks.getSession,
  requireSession: vi.fn(),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: mocks.createClient,
  createPasswordCheckClient: mocks.createPasswordCheckClient,
}));
vi.mock("@/lib/security/rate-limit", () => ({ rateLimit: mocks.rateLimit }));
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
  mocks.rateLimit.mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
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
  const current = { currentPassword: "old password 123" };

  it("accepts the current password and a long new password typed twice", () => {
    const input = { ...current, password: "correct horse battery", confirmPassword: "correct horse battery" };
    expect(changePasswordSchema.safeParse(input).success).toBe(true);
  });

  it.each([
    ["a short password", { ...current, password: "short", confirmPassword: "short" }],
    ["two different passwords", { ...current, password: "correct horse battery", confirmPassword: "correct horse" }],
    ["a missing confirmation", { ...current, password: "correct horse battery" }],
    ["a missing current password", { password: "correct horse battery", confirmPassword: "correct horse battery" }],
    ["an empty current password", { currentPassword: "", password: "correct horse battery", confirmPassword: "correct horse battery" }],
  ])("refuses %s", (_label, input) => {
    expect(changePasswordSchema.safeParse(input).success).toBe(false);
  });
});

describe("changePasswordAction", () => {
  const input = {
    currentPassword: "old password 123",
    password: "correct horse battery",
    confirmPassword: "correct horse battery",
  };

  function authClient(updateError: unknown = null, signOutError: unknown = null) {
    const auth = {
      updateUser: vi.fn().mockResolvedValue({ error: updateError }),
      signOut: vi.fn().mockResolvedValue({ error: signOutError }),
    };
    mocks.createClient.mockResolvedValue({ auth });
    return auth;
  }

  /** The separate, session-less client that checks the current password. */
  function verifier(signInError: unknown = null) {
    const auth = {
      signInWithPassword: vi.fn().mockResolvedValue({ data: {}, error: signInError }),
      signOut: vi.fn().mockResolvedValue({ error: null }),
    };
    mocks.createPasswordCheckClient.mockReturnValue({ auth });
    return auth;
  }

  it("refuses a signed-out caller", async () => {
    mocks.getSession.mockResolvedValue(null);
    const auth = authClient();
    const check = verifier();

    expect(await changePasswordAction(input)).toMatchObject({ error: { code: "UNAUTHENTICATED" } });
    expect(check.signInWithPassword).not.toHaveBeenCalled();
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it("refuses invalid input with field errors", async () => {
    const auth = authClient();
    const check = verifier();

    const result = await changePasswordAction({ ...input, confirmPassword: "x" });

    expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    if (!result.ok) expect(result.error.fieldErrors?.confirmPassword).toBeDefined();
    expect(check.signInWithPassword).not.toHaveBeenCalled();
    expect(auth.updateUser).not.toHaveBeenCalled();
    // A form mistake is not a password try and is not counted.
    expect(mocks.rateLimit).not.toHaveBeenCalled();
  });

  it("requires the current password", async () => {
    const auth = authClient();
    const check = verifier();

    const result = await changePasswordAction({ password: input.password, confirmPassword: input.confirmPassword });

    expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    if (!result.ok) expect(result.error.fieldErrors?.currentPassword).toEqual(["Enter your current password"]);
    expect(check.signInWithPassword).not.toHaveBeenCalled();
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it("changes nothing when the current password is wrong", async () => {
    const auth = authClient();
    const check = verifier({ code: "invalid_credentials", status: 400, name: "AuthApiError", message: "raw provider text" });

    const result = await changePasswordAction(input);

    expect(check.signInWithPassword).toHaveBeenCalledTimes(1);
    // A failed check opened no session, so there is none to close.
    expect(check.signOut).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    if (!result.ok) {
      expect(result.error.fieldErrors?.currentPassword).toEqual(["The current password is not correct."]);
      expect(result.error.message).not.toContain("raw provider text");
    }
    expect(auth.updateUser).not.toHaveBeenCalled();
    expect(auth.signOut).not.toHaveBeenCalled();
    expect(mocks.logActivity).not.toHaveBeenCalled();
    // Neither password reaches a log line.
    const logged = JSON.stringify(mocks.logger.warn.mock.calls);
    expect(logged).not.toContain(input.currentPassword);
    expect(logged).not.toContain(input.password);
  });

  it("checks the password of the session's own email on a client that keeps no session", async () => {
    const auth = authClient();
    const check = verifier();

    // An email in the input is ignored: only the verified session says whose password it is.
    expect(await changePasswordAction({ ...input, email: "victim@example.com" })).toEqual({ ok: true, data: undefined });

    expect(check.signInWithPassword).toHaveBeenCalledWith({ email: USER.email, password: input.currentPassword });
    // The session of the check is closed again, without touching the caller's cookies.
    expect(check.signOut).toHaveBeenCalledWith({ scope: "local" });
    expect(check.signInWithPassword.mock.invocationCallOrder[0]).toBeLessThan(
      auth.updateUser.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it("is rate limited per user before the password is tried", async () => {
    const auth = authClient();
    const check = verifier();
    mocks.rateLimit.mockResolvedValue({ allowed: false, retryAfterSeconds: 600 });

    const result = await changePasswordAction(input);

    expect(mocks.rateLimit).toHaveBeenCalledWith("passwordChange", TEST_IDS.user);
    expect(result).toMatchObject({ ok: false, error: { code: "RATE_LIMITED", retryAfterSeconds: 600 } });
    expect(check.signInWithPassword).not.toHaveBeenCalled();
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it("answers CONFLICT for an account without an email address", async () => {
    mocks.getSession.mockResolvedValue({ ...USER, email: null });
    const auth = authClient();
    const check = verifier();

    expect(await changePasswordAction(input)).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
    expect(check.signInWithPassword).not.toHaveBeenCalled();
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it("changes the password, ends the other sessions and writes an audit entry", async () => {
    const auth = authClient();
    verifier();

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
    const logged = JSON.stringify([mocks.logActivity.mock.calls, mocks.logger.warn.mock.calls]);
    expect(logged).not.toContain(input.password);
    expect(logged).not.toContain(input.currentPassword);
  });

  it.each([
    ["same_password", 422, "VALIDATION"],
    ["weak_password", 422, "VALIDATION"],
    ["over_request_rate_limit", 429, "RATE_LIMITED"],
    ["session_not_found", 403, "UNAUTHENTICATED"],
    ["unexpected_failure", 500, "INTERNAL"],
  ])("maps the auth error %s", async (code, status, expected) => {
    const auth = authClient({ code, status, name: "AuthApiError", message: "raw provider text" });
    verifier();

    const result = await changePasswordAction(input);

    expect(result).toMatchObject({ ok: false, error: { code: expected } });
    if (!result.ok) expect(result.error.message).not.toContain("raw provider text");
    expect(auth.signOut).not.toHaveBeenCalled();
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });
});
