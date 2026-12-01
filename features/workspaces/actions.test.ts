// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  authorizeAction: vi.fn(),
  createClient: vi.fn(),
  logActivity: vi.fn(),
  rateLimit: vi.fn(),
  revalidatePath: vi.fn(),
  redirect: vi.fn(),
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("@/lib/dal/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/lib/dal/workspace", () => ({ authorizeAction: mocks.authorizeAction }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.createClient }));
vi.mock("@/lib/audit/log", () => ({ logActivity: mocks.logActivity }));
vi.mock("@/lib/security/rate-limit", () => ({ rateLimit: mocks.rateLimit }));
vi.mock("@/lib/logger", () => ({ logger: mocks.logger }));

import type { Role } from "@/lib/dal/permissions";

import {
  completeOnboardingAction,
  createWorkspaceAction,
  deleteWorkspaceAction,
  updateWorkspaceAction,
} from "./actions";
import type { CreateWorkspaceInput, DeleteWorkspaceInput, UpdateWorkspaceInput } from "./schemas";
import {
  authorizeWith,
  fakeContext,
  fakeSupabase,
  RedirectSignal,
  TEST_IDS,
  type AuthState,
  type FakeSupabase,
} from "./test-support";

const USER = { id: TEST_IDS.user, email: "owner@acme.test", aal: "aal1" };
const state: AuthState = { signedIn: true, ctx: null };

/** Signs in as a member of `acme` with `role`, using `supabase` as the session client. */
function actAs(role: Role, supabase: FakeSupabase) {
  state.signedIn = true;
  state.ctx = fakeContext(role, supabase.client);
  mocks.createClient.mockResolvedValue(supabase.client);
}

function signOut() {
  state.signedIn = false;
  state.ctx = null;
  mocks.getSession.mockResolvedValue(null);
}

const workspaceRow = {
  id: TEST_IDS.workspace,
  slug: "acme-inc",
  name: "Acme Inc",
  timezone: "Europe/London",
  logo_path: null,
  approval_required: false,
};

beforeEach(() => {
  vi.clearAllMocks();
  state.signedIn = true;
  state.ctx = null;
  mocks.getSession.mockResolvedValue(USER);
  mocks.authorizeAction.mockImplementation(authorizeWith(state));
  mocks.logActivity.mockResolvedValue(true);
  mocks.rateLimit.mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
  mocks.redirect.mockImplementation((url: string) => {
    throw new RedirectSignal(url);
  });
});

describe("createWorkspaceAction", () => {
  const input: CreateWorkspaceInput = { name: "Acme Inc", slug: "acme-inc", timezone: "Europe/London" };

  it("refuses a signed-out caller before touching the database", async () => {
    signOut();
    const result = await createWorkspaceAction(input);
    expect(result).toMatchObject({ ok: false, error: { code: "UNAUTHENTICATED" } });
    expect(mocks.createClient).not.toHaveBeenCalled();
    expect(mocks.rateLimit).not.toHaveBeenCalled();
  });

  it("is rate limited per user before the database function is called", async () => {
    const supabase = fakeSupabase({}, { create_workspace: { data: workspaceRow } });
    mocks.createClient.mockResolvedValue(supabase.client);
    mocks.rateLimit.mockResolvedValue({ allowed: false, retryAfterSeconds: 1500 });

    const result = await createWorkspaceAction(input);

    expect(mocks.rateLimit).toHaveBeenCalledWith("workspaceCreate", TEST_IDS.user);
    expect(result).toMatchObject({ ok: false, error: { code: "RATE_LIMITED", retryAfterSeconds: 1500 } });
    if (!result.ok) expect(result.error.message).toContain("25 minutes");
    expect(supabase.rpc).not.toHaveBeenCalled();
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });

  it.each([
    ["a short name", { ...input, name: "A" }, "name"],
    ["a bad slug", { ...input, slug: "Not A Slug" }, "slug"],
    ["an unknown time zone", { ...input, timezone: "Nowhere/City" }, "timezone"],
  ])("refuses %s with a field error", async (_label, bad, field) => {
    const result = await createWorkspaceAction(bad);
    expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    if (!result.ok) expect(result.error.fieldErrors?.[field]).toBeDefined();
    expect(mocks.createClient).not.toHaveBeenCalled();
  });

  it("refuses input that is not an object", async () => {
    const result = await createWorkspaceAction("acme" as unknown as CreateWorkspaceInput);
    expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
  });

  it("creates the workspace through the database function and writes the audit entry", async () => {
    const supabase = fakeSupabase({}, { create_workspace: { data: workspaceRow } });
    mocks.createClient.mockResolvedValue(supabase.client);

    const result = await createWorkspaceAction(input);

    expect(result).toEqual({ ok: true, data: { slug: "acme-inc" } });
    expect(supabase.rpc).toHaveBeenCalledWith("create_workspace", {
      p_name: "Acme Inc",
      p_slug: "acme-inc",
      p_timezone: "Europe/London",
    });
    expect(mocks.logActivity).toHaveBeenCalledWith(
      { workspaceId: TEST_IDS.workspace, actorId: USER.id },
      "workspace.created",
      { type: "workspace", id: TEST_IDS.workspace },
      expect.objectContaining({ slug: "acme-inc" }),
    );
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/workspaces");
  });

  it("suggests a slug from the name when none is sent", async () => {
    const supabase = fakeSupabase({}, { create_workspace: { data: workspaceRow } });
    mocks.createClient.mockResolvedValue(supabase.client);

    await createWorkspaceAction({ name: "Café Zoë", timezone: "UTC" });

    expect(supabase.rpc).toHaveBeenCalledWith(
      "create_workspace",
      expect.objectContaining({ p_slug: "cafe-zoe" }),
    );
  });

  it("tries another suggested slug when the first one is taken", async () => {
    const taken = { error: { message: "CONFLICT", details: "slug_taken", code: "SF409" } };
    const supabase = fakeSupabase({}, { create_workspace: [taken, { data: workspaceRow }] });
    mocks.createClient.mockResolvedValue(supabase.client);

    const result = await createWorkspaceAction({ name: "Acme Inc", timezone: "UTC" });

    expect(result.ok).toBe(true);
    expect(supabase.rpc).toHaveBeenCalledTimes(2);
    const secondSlug = (supabase.rpc.mock.calls[1]?.[1] as { p_slug: string }).p_slug;
    expect(secondSlug).toMatch(/^acme-inc-[0-9a-f]{6}$/);
  });

  it("does not replace a slug the user chose: a taken slug is a field error", async () => {
    const taken = { error: { message: "CONFLICT", details: "slug_taken", code: "SF409" } };
    const supabase = fakeSupabase({}, { create_workspace: taken });
    mocks.createClient.mockResolvedValue(supabase.client);

    const result = await createWorkspaceAction(input);

    expect(supabase.rpc).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
    if (!result.ok) expect(result.error.fieldErrors?.slug).toBeDefined();
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });

  it.each([
    ["FORBIDDEN", "email_not_verified", "FORBIDDEN", /verify your email/i],
    ["VALIDATION", "timezone_unknown", "VALIDATION", /time zone/i],
    ["UNAUTHENTICATED", null, "UNAUTHENTICATED", /sign in/i],
  ])("maps the database answer %s / %s", async (message, details, code, text) => {
    const supabase = fakeSupabase({}, { create_workspace: { error: { message, details } } });
    mocks.createClient.mockResolvedValue(supabase.client);

    const result = await createWorkspaceAction(input);

    expect(result).toMatchObject({ ok: false, error: { code } });
    if (!result.ok) expect(result.error.message).toMatch(text);
  });

  it("hides an unexpected database error", async () => {
    const supabase = fakeSupabase(
      {},
      { create_workspace: { error: { message: "connection reset by peer", code: "08006" } } },
    );
    mocks.createClient.mockResolvedValue(supabase.client);

    const result = await createWorkspaceAction(input);

    expect(result).toMatchObject({ ok: false, error: { code: "INTERNAL" } });
    if (!result.ok) expect(result.error.message).not.toContain("connection reset");
  });
});

describe("updateWorkspaceAction", () => {
  const input: UpdateWorkspaceInput = {
    workspaceSlug: "acme",
    name: "Acme Incorporated",
    timezone: "America/New_York",
    approvalRequired: true,
  };

  it("refuses a signed-out caller", async () => {
    signOut();
    expect(await updateWorkspaceAction(input)).toMatchObject({
      ok: false,
      error: { code: "UNAUTHENTICATED" },
    });
  });

  it("answers NOT_FOUND for a workspace the caller is not a member of", async () => {
    actAs("owner", fakeSupabase());
    const result = await updateWorkspaceAction({ ...input, workspaceSlug: "globex" });
    expect(result).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  });

  it("answers NOT_FOUND when the slug is missing from the input", async () => {
    actAs("owner", fakeSupabase());
    const result = await updateWorkspaceAction({} as UpdateWorkspaceInput);
    expect(result).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  });

  it.each(["editor", "contributor", "viewer"] as const)("refuses the %s role", async (role) => {
    const supabase = fakeSupabase();
    actAs(role, supabase);
    const result = await updateWorkspaceAction(input);
    expect(result).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    expect(supabase.from).not.toHaveBeenCalled();
  });

  it("refuses invalid input after the permission check", async () => {
    const supabase = fakeSupabase();
    actAs("admin", supabase);
    const result = await updateWorkspaceAction({ ...input, name: "" });
    expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    expect(supabase.from).not.toHaveBeenCalled();
  });

  it("refuses a logo that is stored in the folder of another workspace", async () => {
    const supabase = fakeSupabase();
    actAs("owner", supabase);
    const result = await updateWorkspaceAction({
      ...input,
      logoPath: `${TEST_IDS.otherWorkspace}/logo.png`,
    });
    expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    expect(supabase.from).not.toHaveBeenCalled();
  });

  it("updates only the workspace of the verified membership and audits what changed", async () => {
    const supabase = fakeSupabase({
      workspaces: {
        data: {
          ...workspaceRow,
          slug: "acme",
          name: "Acme Incorporated",
          timezone: "America/New_York",
          approval_required: true,
        },
      },
    });
    actAs("admin", supabase);

    const result = await updateWorkspaceAction(input);

    expect(result).toEqual({
      ok: true,
      data: {
        id: TEST_IDS.workspace,
        slug: "acme",
        name: "Acme Incorporated",
        timezone: "America/New_York",
        logoPath: null,
        approvalRequired: true,
      },
    });
    const [query] = supabase.queriesFor("workspaces");
    expect(query?.argsOf("update")).toEqual([
      { name: "Acme Incorporated", timezone: "America/New_York", approval_required: true },
    ]);
    expect(query?.has("eq", "id", TEST_IDS.workspace)).toBe(true);
    expect(mocks.logActivity).toHaveBeenCalledWith(
      state.ctx,
      "workspace.updated",
      { type: "workspace", id: TEST_IDS.workspace },
      {
        name: { before: "Acme Inc", after: "Acme Incorporated" },
        timezone: { before: "Europe/London", after: "America/New_York" },
        approval_required: { before: false, after: true },
      },
    );
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/(app)/w/[workspaceSlug]", "layout");
  });

  it("answers NOT_FOUND when Row Level Security lets no row through", async () => {
    actAs("admin", fakeSupabase({ workspaces: { data: null } }));
    expect(await updateWorkspaceAction(input)).toMatchObject({
      ok: false,
      error: { code: "NOT_FOUND" },
    });
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });
});

describe("deleteWorkspaceAction", () => {
  const input: DeleteWorkspaceInput = { workspaceSlug: "acme", confirmName: "Acme Inc" };

  it("refuses a signed-out caller", async () => {
    signOut();
    expect(await deleteWorkspaceAction(input)).toMatchObject({
      ok: false,
      error: { code: "UNAUTHENTICATED" },
    });
  });

  it.each(["admin", "editor", "contributor", "viewer"] as const)(
    "refuses the %s role: only the owner deletes",
    async (role) => {
      const supabase = fakeSupabase();
      actAs(role, supabase);
      expect(await deleteWorkspaceAction(input)).toMatchObject({
        ok: false,
        error: { code: "FORBIDDEN" },
      });
      expect(supabase.rpc).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["a different name", "Acme"],
    ["the slug instead of the name", "acme"],
    ["different capitals", "acme inc"],
    ["nothing", ""],
  ])("refuses %s as confirmation", async (_label, confirmName) => {
    const supabase = fakeSupabase();
    actAs("owner", supabase);

    const result = await deleteWorkspaceAction({ ...input, confirmName });

    expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    if (!result.ok) expect(result.error.fieldErrors?.confirmName).toBeDefined();
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("refuses a missing confirmation", async () => {
    const supabase = fakeSupabase();
    actAs("owner", supabase);
    const result = await deleteWorkspaceAction({ workspaceSlug: "acme" } as DeleteWorkspaceInput);
    expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("soft-deletes the workspace of the membership, audits and redirects", async () => {
    const supabase = fakeSupabase({}, { delete_workspace: {} });
    actAs("owner", supabase);

    await expect(deleteWorkspaceAction(input)).rejects.toMatchObject({ url: "/workspaces" });

    expect(supabase.rpc).toHaveBeenCalledWith("delete_workspace", {
      p_workspace_id: TEST_IDS.workspace,
    });
    expect(mocks.logActivity).toHaveBeenCalledWith(
      state.ctx,
      "workspace.deleted",
      { type: "workspace", id: TEST_IDS.workspace },
      { name: "Acme Inc", slug: "acme" },
    );
  });

  it("maps a refusal from the database function and does not redirect", async () => {
    const supabase = fakeSupabase(
      {},
      { delete_workspace: { error: { message: "FORBIDDEN", details: "owner_only" } } },
    );
    actAs("owner", supabase);

    const result = await deleteWorkspaceAction(input);

    expect(result).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    expect(mocks.redirect).not.toHaveBeenCalled();
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });
});

describe("completeOnboardingAction", () => {
  it("refuses a signed-out caller", async () => {
    signOut();
    expect(await completeOnboardingAction()).toMatchObject({
      ok: false,
      error: { code: "UNAUTHENTICATED" },
    });
    expect(mocks.createClient).not.toHaveBeenCalled();
  });

  it("marks only the profile of the caller", async () => {
    const supabase = fakeSupabase({ profiles: {} });
    mocks.createClient.mockResolvedValue(supabase.client);

    expect(await completeOnboardingAction()).toEqual({ ok: true, data: undefined });

    const [query] = supabase.queriesFor("profiles");
    expect(query?.has("eq", "id", USER.id)).toBe(true);
    expect(Object.keys((query?.argsOf("update")?.[0] ?? {}) as object)).toEqual([
      "onboarding_completed_at",
    ]);
  });

  it("reports a database failure without its text", async () => {
    const supabase = fakeSupabase({ profiles: { error: { message: "permission denied", code: "42501" } } });
    mocks.createClient.mockResolvedValue(supabase.client);

    const result = await completeOnboardingAction();
    expect(result).toMatchObject({ ok: false, error: { code: "INTERNAL" } });
    if (!result.ok) expect(result.error.message).not.toContain("permission denied");
  });
});
