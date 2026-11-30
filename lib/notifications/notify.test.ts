import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createAdminClient: vi.fn(),
  logError: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mocks.createAdminClient }));
vi.mock("@/lib/logger", () => ({
  logger: { error: mocks.logError, info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

import { notify } from "./notify";

const WORKSPACE_ID = "aaaaaaaa-0000-4000-8000-000000000001";
const USER_A = "a0000000-0000-4000-8000-000000000001";
const USER_B = "a0000000-0000-4000-8000-000000000002";
const OUTSIDER = "b0000000-0000-4000-8000-000000000001";

type Result = { data?: unknown; error: { code: string; message: string } | null };

function setup(members: Result, write: Result = { error: null }) {
  const membersQuery = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    in: vi.fn().mockResolvedValue(members),
  };
  const insert = vi.fn().mockResolvedValue(write);
  const upsert = vi.fn().mockResolvedValue(write);
  const from = vi.fn((table: string) =>
    table === "workspace_members" ? membersQuery : { insert, upsert },
  );
  mocks.createAdminClient.mockReturnValue({ from });
  return { membersQuery, insert, upsert, from };
}

const payload = { workspaceId: WORKSPACE_ID, type: "member.role_changed", title: "Your role changed" };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.createAdminClient.mockReset();
});

describe("notify", () => {
  it("does nothing for an empty recipient list", async () => {
    await expect(notify([], payload)).resolves.toEqual({ ok: true, recipients: 0 });
    expect(mocks.createAdminClient).not.toHaveBeenCalled();
  });

  it("inserts one row per active member and skips users outside the workspace", async () => {
    const { membersQuery, insert, upsert } = setup({
      data: [{ user_id: USER_A }, { user_id: USER_B }],
      error: null,
    });

    const result = await notify([USER_A, USER_B, OUTSIDER, USER_A], {
      ...payload,
      severity: "warning",
      body: "Now an editor",
      actionUrl: "/w/acme/team",
    });

    expect(result).toEqual({ ok: true, recipients: 2 });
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
  });

  it("upserts and ignores duplicates when a dedupe key is given", async () => {
    const { insert, upsert } = setup({ data: [{ user_id: USER_A }], error: null });

    await notify([USER_A], { ...payload, dedupeKey: "token-expiring:account-1" });

    expect(insert).not.toHaveBeenCalled();
    expect(upsert).toHaveBeenCalledWith(
      [expect.objectContaining({ user_id: USER_A, dedupe_key: "token-expiring:account-1" })],
      { onConflict: "user_id,dedupe_key", ignoreDuplicates: true },
    );
  });

  it("drops an action URL that is not a relative app path", async () => {
    const { insert } = setup({ data: [{ user_id: USER_A }], error: null });

    await notify([USER_A], { ...payload, actionUrl: "https://evil.example/phish" });
    await notify([USER_A], { ...payload, actionUrl: "//evil.example" });

    expect(insert).toHaveBeenNthCalledWith(1, [expect.objectContaining({ action_url: null })]);
    expect(insert).toHaveBeenNthCalledWith(2, [expect.objectContaining({ action_url: null })]);
  });

  it("writes nothing when no listed user is a member", async () => {
    const { insert } = setup({ data: [], error: null });
    await expect(notify([OUTSIDER], payload)).resolves.toEqual({ ok: true, recipients: 0 });
    expect(insert).not.toHaveBeenCalled();
  });

  it("reports failure without throwing when the write fails", async () => {
    setup({ data: [{ user_id: USER_A }], error: null }, { error: { code: "23503", message: "fk" } });
    await expect(notify([USER_A], payload)).resolves.toEqual({ ok: false, recipients: 0 });
    expect(mocks.logError).toHaveBeenCalled();
  });

  it("reports failure without throwing when the admin client is not configured", async () => {
    mocks.createAdminClient.mockImplementation(() => {
      throw new Error("Missing environment variable SUPABASE_SECRET_KEY");
    });
    await expect(notify([USER_A], payload)).resolves.toEqual({ ok: false, recipients: 0 });
  });
});
