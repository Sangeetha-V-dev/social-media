import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createAdminClient: vi.fn(),
  sendEmail: vi.fn(),
  logError: vi.fn(),
  logWarn: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mocks.createAdminClient }));
vi.mock("@/config/env", () => ({ env: { NEXT_PUBLIC_APP_URL: "https://app.example" } }));
vi.mock("./mailer", () => ({ sendEmail: mocks.sendEmail }));
vi.mock("@/lib/logger", () => ({
  logger: { error: mocks.logError, info: vi.fn(), warn: mocks.logWarn, debug: vi.fn() },
}));

import { notify } from "./notify";

const WORKSPACE_ID = "aaaaaaaa-0000-4000-8000-000000000001";
const USER_A = "a0000000-0000-4000-8000-000000000001";
const USER_B = "a0000000-0000-4000-8000-000000000002";
const USER_C = "a0000000-0000-4000-8000-000000000003";
const OUTSIDER = "b0000000-0000-4000-8000-000000000001";

type DbError = { code: string; message: string };
type Result = { data?: unknown; error: DbError | null };
type Row = { user_id: string; dedupe_key: string | null } & Record<string, unknown>;

type SetupOptions = {
  members?: Result;
  /** `profiles.notification_settings` by user id. Missing users have `{}`. */
  settings?: Record<string, unknown>;
  profilesError?: DbError;
  writeError?: DbError;
  /** `(user, dedupe_key)` pairs that already exist: an upsert leaves them out of its answer. */
  existing?: string[];
};

function setup(options: SetupOptions = {}) {
  const membersQuery = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    in: vi.fn().mockResolvedValue(options.members ?? { data: [{ user_id: USER_A }], error: null }),
  };
  const profilesIn = vi.fn(async (_column: string, ids: string[]) =>
    options.profilesError
      ? { data: null, error: options.profilesError }
      : {
          data: ids.map((id) => ({ id, notification_settings: options.settings?.[id] ?? {} })),
          error: null,
        },
  );
  const existing = new Set(options.existing ?? []);
  const written = (rows: Row[], dedupe: boolean) => ({
    select: vi.fn(async () =>
      options.writeError
        ? { data: null, error: options.writeError }
        : {
            data: rows
              .filter((row) => !dedupe || !existing.has(`${row.user_id}:${row.dedupe_key}`))
              .map((row) => ({ user_id: row.user_id })),
            error: null,
          },
    ),
  });
  const insert = vi.fn((rows: Row[]) => written(rows, false));
  const upsert = vi.fn((rows: Row[], options?: { ignoreDuplicates?: boolean }) =>
    written(rows, options?.ignoreDuplicates === true),
  );
  const getUserById = vi.fn(async (id: string) => ({ data: { user: { email: `${id}@example.test` } }, error: null }));
  const from = vi.fn((table: string) => {
    if (table === "workspace_members") return membersQuery;
    if (table === "profiles") return { select: () => ({ in: profilesIn }) };
    return { insert, upsert };
  });
  mocks.createAdminClient.mockReturnValue({ from, auth: { admin: { getUserById } } });
  return { membersQuery, profilesIn, insert, upsert, getUserById, from };
}

const payload = { workspaceId: WORKSPACE_ID, type: "member.role_changed", title: "Your role changed" };
const two = { data: [{ user_id: USER_A }, { user_id: USER_B }], error: null };
const three = { data: [{ user_id: USER_A }, { user_id: USER_B }, { user_id: USER_C }], error: null };

function insertedUsers(mock: { mock: { calls: unknown[][] } }, call = 0): string[] {
  return ((mock.mock.calls[call]?.[0] as Row[] | undefined) ?? []).map((row) => row.user_id);
}

function emailedAddresses(): string[] {
  return mocks.sendEmail.mock.calls.map((call) => (call[0] as { to: string }).to);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.createAdminClient.mockReset();
  mocks.sendEmail.mockResolvedValue({ sent: true, id: "email-1" });
});

describe("notify", () => {
  it("does nothing for an empty recipient list", async () => {
    await expect(notify([], payload)).resolves.toEqual({ ok: true, recipients: 0, emails: 0 });
    expect(mocks.createAdminClient).not.toHaveBeenCalled();
  });

  it("inserts one row per active member and skips users outside the workspace", async () => {
    const { membersQuery, insert, upsert } = setup({ members: two });

    const result = await notify([USER_A, USER_B, OUTSIDER, USER_A], {
      ...payload,
      severity: "warning",
      body: "Now an editor",
      actionUrl: "/w/acme/team",
    });

    expect(result).toEqual({ ok: true, recipients: 2, emails: 0 });
    expect(membersQuery.eq).toHaveBeenCalledWith("workspace_id", WORKSPACE_ID);
    expect(membersQuery.eq).toHaveBeenCalledWith("status", "active");
    expect(membersQuery.in).toHaveBeenCalledWith("user_id", [USER_A, USER_B, OUTSIDER]);
    expect(upsert).not.toHaveBeenCalled();
    expect(insert).toHaveBeenCalledWith([
      expect.objectContaining({
        workspace_id: WORKSPACE_ID,
        user_id: USER_A,
        type: "member.role_changed",
        severity: "warning",
        title: "Your role changed",
        body: "Now an editor",
        action_url: "/w/acme/team",
        dedupe_key: null,
      }),
      expect.objectContaining({ user_id: USER_B }),
    ]);
    // No email unless the caller asks for one.
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it("upserts and ignores duplicates when a dedupe key is given", async () => {
    const { insert, upsert } = setup();

    await notify([USER_A], { ...payload, dedupeKey: "token-expiring:account-1" });

    expect(insert).not.toHaveBeenCalled();
    expect(upsert).toHaveBeenCalledWith(
      [expect.objectContaining({ user_id: USER_A, dedupe_key: "token-expiring:account-1" })],
      { onConflict: "user_id,dedupe_key", ignoreDuplicates: true },
    );
  });

  it("drops an action URL that is not a relative app path", async () => {
    const { insert } = setup();

    await notify([USER_A], { ...payload, actionUrl: "https://evil.example/phish" });
    await notify([USER_A], { ...payload, actionUrl: "//evil.example" });

    expect(insert).toHaveBeenNthCalledWith(1, [expect.objectContaining({ action_url: null })]);
    expect(insert).toHaveBeenNthCalledWith(2, [expect.objectContaining({ action_url: null })]);
  });

  it("writes nothing when no listed user is a member", async () => {
    const { insert, profilesIn } = setup({ members: { data: [], error: null } });
    await expect(notify([OUTSIDER], payload)).resolves.toEqual({ ok: true, recipients: 0, emails: 0 });
    expect(insert).not.toHaveBeenCalled();
    // An outsider's settings are never read.
    expect(profilesIn).not.toHaveBeenCalled();
  });

  it("reports failure without throwing when the write fails", async () => {
    setup({ writeError: { code: "23503", message: "fk" } });
    await expect(notify([USER_A], { ...payload, email: true })).resolves.toEqual({ ok: false, recipients: 0, emails: 0 });
    expect(mocks.logError).toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it("reports failure without throwing when the admin client is not configured", async () => {
    mocks.createAdminClient.mockImplementation(() => {
      throw new Error("Missing environment variable SUPABASE_SECRET_KEY");
    });
    await expect(notify([USER_A], payload)).resolves.toEqual({ ok: false, recipients: 0, emails: 0 });
  });
});

describe("notify: per-recipient preferences", () => {
  const settings = {
    // A: publishing in-app off, email on.  B: in-app on, email off.  C: never saved anything.
    [USER_A]: { publishing: { in_app: false, email: true } },
    [USER_B]: { publishing: { in_app: true, email: false } },
  };

  it("writes no in-app row for a user who switched that category's in-app channel off", async () => {
    const { insert, profilesIn } = setup({ members: three, settings });

    const result = await notify([USER_A, USER_B, USER_C], { ...payload, type: "post.failed", title: "A post failed" });

    expect(profilesIn).toHaveBeenCalledWith("id", [USER_A, USER_B, USER_C]);
    expect(insertedUsers(insert)).toEqual([USER_B, USER_C]);
    expect(result).toEqual({ ok: true, recipients: 2, emails: 0 });
  });

  it("applies a switch only to its own category", async () => {
    const { insert } = setup({ members: three, settings });
    await notify([USER_A, USER_B, USER_C], payload); // team, not publishing
    expect(insertedUsers(insert)).toEqual([USER_A, USER_B, USER_C]);
  });

  it("emails only the users whose email channel is on", async () => {
    const { insert, getUserById } = setup({ members: three, settings });

    const result = await notify([USER_A, USER_B, USER_C], {
      ...payload,
      type: "post.failed",
      title: "A post failed",
      body: "Instagram refused the image.",
      actionUrl: "/w/acme/posts/1",
      email: true,
    });

    expect(insertedUsers(insert)).toEqual([USER_B, USER_C]);
    // A has in-app off and email on: no row, but the email. B has email off.
    expect(emailedAddresses()).toEqual([`${USER_A}@example.test`, `${USER_C}@example.test`]);
    expect(getUserById).not.toHaveBeenCalledWith(USER_B);
    expect(result).toEqual({ ok: true, recipients: 2, emails: 2 });
    expect(mocks.sendEmail.mock.calls[0]?.[0]).toMatchObject({
      subject: "SocialFlow AI: A post failed",
      text: expect.stringContaining("https://app.example/w/acme/posts/1"),
    });
  });

  it("writes nothing and still emails when every recipient switched in-app off", async () => {
    const { insert, upsert } = setup({ settings });
    const result = await notify([USER_A], { ...payload, type: "post.failed", email: true });
    expect(insert).not.toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
    expect(result).toEqual({ ok: true, recipients: 0, emails: 1 });
  });

  it("emails a deduplicated notification once: only to users whose row this call created", async () => {
    const key = "account.expiring_soon:account-1";
    const { upsert } = setup({
      members: three,
      // A has in-app off (no row can record the delivery), B already has the row.
      settings: { [USER_A]: { accounts: { in_app: false, email: true } } },
      existing: [`${USER_B}:${key}`],
    });

    const result = await notify([USER_A, USER_B, USER_C], {
      ...payload,
      type: "account.expiring_soon",
      dedupeKey: key,
      email: true,
    });

    expect(insertedUsers(upsert)).toEqual([USER_B, USER_C]);
    expect(emailedAddresses()).toEqual([`${USER_C}@example.test`]);
    expect(result).toEqual({ ok: true, recipients: 2, emails: 1 });
  });

  it("does not count an email the provider did not accept, and never fails because of it", async () => {
    setup();
    mocks.sendEmail.mockResolvedValue({ sent: false, reason: "not_configured" });
    await expect(notify([USER_A], { ...payload, email: true })).resolves.toEqual({ ok: true, recipients: 1, emails: 0 });

    mocks.sendEmail.mockRejectedValue(new Error("boom"));
    await expect(notify([USER_A], { ...payload, email: true })).resolves.toEqual({ ok: true, recipients: 1, emails: 0 });
  });
});

describe("notify: types that cannot be switched off", () => {
  const allOff = {
    accounts: { in_app: false, email: false },
    team: { in_app: false, email: false },
  };

  it.each(["account.needs_reauth", "account_needs_reauth", "invitation.received"])(
    "delivers %s in the app and by email whatever the settings say",
    async (type) => {
      const { insert } = setup({ settings: { [USER_A]: allOff } });
      const result = await notify([USER_A], { ...payload, type, email: true });
      expect(insertedUsers(insert)).toEqual([USER_A]);
      expect(emailedAddresses()).toEqual([`${USER_A}@example.test`]);
      expect(result).toEqual({ ok: true, recipients: 1, emails: 1 });
    },
  );

  it("still lets the other types of the same categories be switched off", async () => {
    const { insert } = setup({ settings: { [USER_A]: allOff } });
    for (const type of ["account.expiring_soon", "member.role_changed"]) {
      await expect(notify([USER_A], { ...payload, type, email: true })).resolves.toEqual({ ok: true, recipients: 0, emails: 0 });
    }
    expect(insert).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });
});

describe("notify: malformed stored settings", () => {
  it.each([
    ["null", null],
    ["a string", "off"],
    ["an array", [false]],
    ["a category that is not an object", { publishing: false }],
    ["switches that are not booleans", { publishing: { in_app: "no", email: 0 } }],
  ])("falls back to the defaults (everything on) for %s", async (_label, stored) => {
    const { insert } = setup({ settings: { [USER_A]: stored } });
    const result = await notify([USER_A], { ...payload, type: "post.failed", email: true });
    expect(insertedUsers(insert)).toEqual([USER_A]);
    expect(result).toEqual({ ok: true, recipients: 1, emails: 1 });
  });

  it("keeps the valid switch when only the other one is malformed", async () => {
    const { insert } = setup({ settings: { [USER_A]: { publishing: { in_app: false, email: "yes" } } } });
    const result = await notify([USER_A], { ...payload, type: "post.failed", email: true });
    expect(insert).not.toHaveBeenCalled();
    expect(result).toEqual({ ok: true, recipients: 0, emails: 1 });
  });

  it("delivers to everyone when the settings cannot be read", async () => {
    const { insert } = setup({ members: two, profilesError: { code: "XX000", message: "down" } });
    const result = await notify([USER_A, USER_B], { ...payload, type: "post.failed" });
    expect(insertedUsers(insert)).toEqual([USER_A, USER_B]);
    expect(result).toMatchObject({ ok: true, recipients: 2 });
    expect(mocks.logWarn).toHaveBeenCalled();
  });
});
