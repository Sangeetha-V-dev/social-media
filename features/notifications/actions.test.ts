import { beforeEach, describe, expect, it, vi } from "vitest";

import { markAllNotificationsReadAction, markNotificationReadAction } from "./actions";

const USER_ID = "a0000000-0000-4000-8000-000000000001";
const WORKSPACE_ID = "aaaaaaaa-0000-4000-8000-000000000001";
const NOTIFICATION_ID = "cccccccc-0000-4000-8000-000000000001";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  authorizeAction: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("next/cache", () => ({ refresh: mocks.refresh }));
vi.mock("@/lib/dal/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/lib/dal/workspace", () => ({ authorizeAction: mocks.authorizeAction }));
vi.mock("@/lib/logger", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

type Filter = [method: "eq" | "is", column: string, value: unknown];

/** Records the update and its filters; awaiting the chain gives the database answer. */
function fakeSupabase(answer: { error: { code: string; message: string } | null } = { error: null }) {
  const calls: { table?: string; values?: unknown; filters: Filter[] } = { filters: [] };
  const chain = {
    update(values: unknown) {
      calls.values = values;
      return chain;
    },
    eq(column: string, value: unknown) {
      calls.filters.push(["eq", column, value]);
      return chain;
    },
    is(column: string, value: unknown) {
      calls.filters.push(["is", column, value]);
      return chain;
    },
    then(resolve: (value: typeof answer) => void) {
      resolve(answer);
    },
  };
  const client = {
    from(table: string) {
      calls.table = table;
      return chain;
    },
  };
  return { client, calls };
}

function signIn(supabase = fakeSupabase()) {
  mocks.getSession.mockResolvedValue({ id: USER_ID, email: "owner@acme.test", aal: "aal1" });
  mocks.authorizeAction.mockResolvedValue({
    ok: true,
    ctx: {
      user: { id: USER_ID },
      workspace: { id: WORKSPACE_ID, slug: "acme" },
      role: "viewer",
      supabase: supabase.client,
    },
  });
  return supabase;
}

beforeEach(() => {
  mocks.getSession.mockReset();
  mocks.authorizeAction.mockReset();
  mocks.refresh.mockReset();
});

describe.each([
  ["markNotificationReadAction", markNotificationReadAction, { workspaceSlug: "acme", notificationId: NOTIFICATION_ID }],
  ["markAllNotificationsReadAction", markAllNotificationsReadAction, { workspaceSlug: "acme" }],
] as const)("%s: guards", (_name, action, validInput) => {
  it("refuses a signed-out caller before looking at the input", async () => {
    mocks.getSession.mockResolvedValue(null);

    const result = await action(validInput);

    expect(result).toEqual({
      ok: false,
      error: { code: "UNAUTHENTICATED", message: "Sign in to continue." },
    });
    expect(mocks.authorizeAction).not.toHaveBeenCalled();
    expect(mocks.refresh).not.toHaveBeenCalled();
  });

  it.each([
    ["nothing", undefined],
    ["a string", "acme"],
    ["a bad slug", { ...validInput, workspaceSlug: "Not A Slug" }],
    ["a missing slug", { notificationId: NOTIFICATION_ID }],
  ])("rejects %s as invalid input without touching the database", async (_label, input) => {
    const supabase = signIn();

    const result = await action(input);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("VALIDATION");
    expect(mocks.authorizeAction).not.toHaveBeenCalled();
    expect(supabase.calls.table).toBeUndefined();
  });

  it("passes on the refusal when the caller is not a member of the workspace", async () => {
    const supabase = signIn();
    mocks.authorizeAction.mockResolvedValue({
      ok: false,
      error: { code: "NOT_FOUND", message: "Workspace not found." },
    });

    const result = await action(validInput);

    expect(result).toEqual({
      ok: false,
      error: { code: "NOT_FOUND", message: "Workspace not found." },
    });
    expect(mocks.authorizeAction).toHaveBeenCalledWith("acme", "workspace.read");
    expect(supabase.calls.table).toBeUndefined();
  });

  it("answers INTERNAL without details when the database refuses", async () => {
    signIn(fakeSupabase({ error: { code: "42501", message: "permission denied for table" } }));

    const result = await action(validInput);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("INTERNAL");
      expect(result.error.message).not.toContain("permission denied");
    }
    expect(mocks.refresh).not.toHaveBeenCalled();
  });
});

describe("markNotificationReadAction", () => {
  it.each([
    ["an id that is not a UUID", "42"],
    ["a filter injection attempt", "1,user_id.neq.x"],
  ])("rejects %s", async (_label, notificationId) => {
    const supabase = signIn();

    const result = await markNotificationReadAction({ workspaceSlug: "acme", notificationId });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("VALIDATION");
      expect(result.error.fieldErrors?.notificationId).toBeDefined();
    }
    expect(supabase.calls.table).toBeUndefined();
  });

  it("sets only read_at, on the caller's own unread row in that workspace", async () => {
    const supabase = signIn();

    const result = await markNotificationReadAction({
      workspaceSlug: "acme",
      notificationId: NOTIFICATION_ID,
      // Extra keys from the client are dropped by the schema.
      user_id: "b0000000-0000-4000-8000-000000000001",
    });

    expect(result).toEqual({ ok: true, data: undefined });
    expect(supabase.calls.table).toBe("notifications");
    expect(Object.keys(supabase.calls.values as object)).toEqual(["read_at"]);
    expect(supabase.calls.filters).toEqual([
      ["eq", "id", NOTIFICATION_ID],
      ["eq", "workspace_id", WORKSPACE_ID],
      ["eq", "user_id", USER_ID],
      ["is", "read_at", null],
    ]);
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
  });
});

describe("markAllNotificationsReadAction", () => {
  it("marks the caller's unread rows of that workspace only", async () => {
    const supabase = signIn();

    const result = await markAllNotificationsReadAction({ workspaceSlug: "acme" });

    expect(result).toEqual({ ok: true, data: undefined });
    expect(Object.keys(supabase.calls.values as object)).toEqual(["read_at"]);
    expect(supabase.calls.filters).toEqual([
      ["eq", "workspace_id", WORKSPACE_ID],
      ["eq", "user_id", USER_ID],
      ["is", "read_at", null],
    ]);
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
  });
});
