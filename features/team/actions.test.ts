// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  authorizeAction: vi.fn(),
  lookupWorkspace: vi.fn(),
  createClient: vi.fn(),
  logActivity: vi.fn(),
  rateLimit: vi.fn(),
  sendEmail: vi.fn(),
  notify: vi.fn(),
  assertWithinLimit: vi.fn(),
  revalidatePath: vi.fn(),
  redirect: vi.fn(),
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("@/config/env", () => ({ env: { NEXT_PUBLIC_APP_URL: "https://app.example" } }));
vi.mock("@/lib/dal/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/lib/dal/workspace", () => ({
  authorizeAction: mocks.authorizeAction,
  lookupWorkspace: mocks.lookupWorkspace,
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.createClient }));
vi.mock("@/lib/audit/log", () => ({ logActivity: mocks.logActivity }));
vi.mock("@/lib/security/rate-limit", () => ({ rateLimit: mocks.rateLimit }));
vi.mock("@/lib/notifications/mailer", () => ({ sendEmail: mocks.sendEmail }));
vi.mock("@/lib/notifications/notify", () => ({ notify: mocks.notify }));
vi.mock("@/features/billing/limits", () => ({ assertWithinLimit: mocks.assertWithinLimit }));
vi.mock("@/lib/logger", () => ({ logger: mocks.logger }));

import {
  authorizeWith,
  fakeContext,
  fakeSupabase,
  RedirectSignal,
  TEST_IDS,
  type AuthState,
  type FakeResult,
  type FakeSupabase,
} from "@/features/workspaces/test-support";
import type { Role } from "@/lib/dal/permissions";

import {
  acceptInvitationAction,
  changeMemberRoleAction,
  inviteMemberAction,
  leaveWorkspaceAction,
  removeMemberAction,
  resendInvitationAction,
  revokeInvitationAction,
  transferOwnershipAction,
} from "./actions";
import type { InviteMemberInput } from "./schemas";
import { hashInvitationToken } from "./tokens";

const USER = { id: TEST_IDS.user, email: "owner@acme.test", aal: "aal1" };
const state: AuthState = { signedIn: true, ctx: null };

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

/** A row of `workspace_members` as `findMember` selects it. */
function memberRow(role: Role, overrides: Record<string, unknown> = {}): FakeResult {
  return {
    data: {
      id: TEST_IDS.otherMember,
      user_id: TEST_IDS.otherUser,
      role,
      status: "active",
      ...overrides,
    },
  };
}

const membersRpc: FakeResult = {
  data: [
    {
      member_id: TEST_IDS.member,
      user_id: TEST_IDS.user,
      role: "owner",
      status: "active",
      joined_at: "2026-01-01T00:00:00Z",
      full_name: "Olivia Owner",
      avatar_url: null,
      email: "owner@acme.test",
    },
    {
      member_id: TEST_IDS.otherMember,
      user_id: TEST_IDS.otherUser,
      role: "editor",
      status: "active",
      joined_at: "2026-01-02T00:00:00Z",
      full_name: null,
      avatar_url: null,
      email: "Editor@Acme.test",
    },
  ],
};

const invitationRow = {
  id: TEST_IDS.invitation,
  email: "new.person@example.com",
  role: "editor",
  created_at: "2026-01-01T00:00:00Z",
  expires_at: "2999-01-08T00:00:00Z",
};

beforeEach(() => {
  vi.clearAllMocks();
  state.signedIn = true;
  state.ctx = null;
  mocks.getSession.mockResolvedValue(USER);
  mocks.authorizeAction.mockImplementation(authorizeWith(state));
  mocks.logActivity.mockResolvedValue(true);
  mocks.rateLimit.mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
  mocks.sendEmail.mockResolvedValue({ sent: true, id: "email_1" });
  mocks.notify.mockResolvedValue({ ok: true, recipients: 1 });
  mocks.assertWithinLimit.mockResolvedValue({
    ok: true,
    metric: "members",
    limit: 10,
    used: 2,
    planName: "Pro",
  });
  mocks.redirect.mockImplementation((url: string) => {
    throw new RedirectSignal(url);
  });
});

describe("inviteMemberAction", () => {
  const input: InviteMemberInput = {
    workspaceSlug: "acme",
    email: "New.Person@example.com",
    role: "editor",
  };

  function inviteSetup(insertResult: FakeResult = { data: invitationRow }) {
    const supabase = fakeSupabase(
      { workspace_invitations: insertResult },
      { get_workspace_members: membersRpc },
    );
    actAs("admin", supabase);
    return supabase;
  }

  it("refuses a signed-out caller", async () => {
    signOut();
    expect(await inviteMemberAction(input)).toMatchObject({
      ok: false,
      error: { code: "UNAUTHENTICATED" },
    });
    expect(mocks.rateLimit).not.toHaveBeenCalled();
  });

  it("answers NOT_FOUND for a workspace the caller is not a member of", async () => {
    actAs("owner", fakeSupabase());
    expect(await inviteMemberAction({ ...input, workspaceSlug: "globex" })).toMatchObject({
      ok: false,
      error: { code: "NOT_FOUND" },
    });
  });

  it.each(["editor", "contributor", "viewer"] as const)(
    "refuses the %s role without creating or sending anything",
    async (role) => {
      const supabase = fakeSupabase();
      actAs(role, supabase);

      const result = await inviteMemberAction(input);

      expect(result).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
      expect(supabase.from).not.toHaveBeenCalled();
      expect(mocks.sendEmail).not.toHaveBeenCalled();
      expect(mocks.rateLimit).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["a bad email", { ...input, email: "nope" }, "email"],
    ["the owner role", { ...input, role: "owner" as never }, "role"],
    ["a missing role", { workspaceSlug: "acme", email: "a@example.com" } as InviteMemberInput, "role"],
  ])("refuses %s", async (_label, bad, field) => {
    const supabase = inviteSetup();

    const result = await inviteMemberAction(bad);

    expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    if (!result.ok) expect(result.error.fieldErrors?.[field]).toBeDefined();
    expect(supabase.from).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it("returns RATE_LIMITED with a retry time when the workspace is over its limit", async () => {
    const supabase = inviteSetup();
    mocks.rateLimit.mockImplementation(async (name: string) =>
      name === "teamInvitation" ? { allowed: false, retryAfterSeconds: 1500 } : { allowed: true, retryAfterSeconds: 0 },
    );

    const result = await inviteMemberAction(input);

    expect(mocks.rateLimit).toHaveBeenCalledWith("teamInvitationByUser", TEST_IDS.user);
    expect(mocks.rateLimit).toHaveBeenCalledWith("teamInvitation", TEST_IDS.workspace);
    expect(result).toMatchObject({
      ok: false,
      error: { code: "RATE_LIMITED", retryAfterSeconds: 1500 },
    });
    if (!result.ok) {
      expect(result.error.message).toContain("25 minutes");
      expect(result.error.message).toContain("This workspace has sent");
    }
    expect(supabase.from).not.toHaveBeenCalled();
  });

  it("returns RATE_LIMITED when the user is over their own limit, without counting against the workspace", async () => {
    const supabase = inviteSetup();
    mocks.rateLimit.mockImplementation(async (name: string) =>
      name === "teamInvitationByUser" ? { allowed: false, retryAfterSeconds: 600 } : { allowed: true, retryAfterSeconds: 0 },
    );

    const result = await inviteMemberAction(input);

    expect(mocks.rateLimit).toHaveBeenCalledTimes(1);
    expect(mocks.rateLimit).toHaveBeenCalledWith("teamInvitationByUser", TEST_IDS.user);
    expect(result).toMatchObject({ ok: false, error: { code: "RATE_LIMITED", retryAfterSeconds: 600 } });
    if (!result.ok) expect(result.error.message).toContain("You have sent too many invitations");
    expect(supabase.from).not.toHaveBeenCalled();
  });

  it("passes on the seat limit of the database when the insert is refused there", async () => {
    inviteSetup({ error: { code: "SF429", message: "LIMIT_REACHED", details: "max_members" } });

    const result = await inviteMemberAction(input);

    expect(result).toMatchObject({ ok: false, error: { code: "LIMIT_REACHED" } });
    if (!result.ok) expect(result.error.message).toContain("no free seat");
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it("returns LIMIT_REACHED when the plan has no seat left", async () => {
    const supabase = inviteSetup();
    mocks.assertWithinLimit.mockResolvedValue({
      ok: false,
      error: { code: "LIMIT_REACHED", message: "The Free plan allows 2 members." },
    });

    const result = await inviteMemberAction(input);

    expect(result).toMatchObject({ ok: false, error: { code: "LIMIT_REACHED" } });
    expect(supabase.from).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it("refuses an address that already belongs to a member (any letter case)", async () => {
    const supabase = inviteSetup();

    const result = await inviteMemberAction({ ...input, email: "EDITOR@acme.test" });

    expect(result).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
    expect(supabase.from).not.toHaveBeenCalled();
  });

  it("stores only the hash of the token and emails the link (the database audits the insert)", async () => {
    const supabase = inviteSetup();

    const result = await inviteMemberAction(input);

    expect(result).toMatchObject({
      ok: true,
      data: {
        emailSent: true,
        inviteUrl: null,
        invitation: { id: TEST_IDS.invitation, email: "new.person@example.com", role: "editor" },
      },
    });

    const [insertQuery] = supabase.queriesFor("workspace_invitations");
    const row = insertQuery?.argsOf("insert")?.[0] as Record<string, string>;
    expect(row).toMatchObject({
      workspace_id: TEST_IDS.workspace,
      email: "new.person@example.com",
      role: "editor",
      invited_by: TEST_IDS.user,
    });
    expect(row.token_hash).toMatch(/^[0-9a-f]{64}$/);
    // The columns read back never include the token hash.
    expect(String(insertQuery?.argsOf("select")?.[0])).not.toContain("token");

    const email = mocks.sendEmail.mock.calls[0]?.[0] as { to: string; text: string };
    expect(email.to).toBe("new.person@example.com");
    const token = /https:\/\/app\.example\/invite\/([A-Za-z0-9_-]+)/.exec(email.text)?.[1];
    expect(token).toBeDefined();
    expect(hashInvitationToken(token ?? "")).toBe(row.token_hash);

    // The raw token is in the email only: not in the result. `member.invited` is written by
    // the invitation trigger in the same transaction as the insert, not a second time here.
    expect(JSON.stringify(result)).not.toContain(token);
    expect(mocks.logActivity).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/w/acme/team");
  });

  it("gives the admin the link when no email provider is configured", async () => {
    inviteSetup();
    mocks.sendEmail.mockResolvedValue({ sent: false, reason: "not_configured" });

    const result = await inviteMemberAction(input);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.emailSent).toBe(false);
      expect(result.data.inviteUrl).toMatch(/^https:\/\/app\.example\/invite\/[A-Za-z0-9_-]{43}$/);
    }
  });

  it("does not hand out the link when the provider failed", async () => {
    inviteSetup();
    mocks.sendEmail.mockResolvedValue({ sent: false, reason: "provider_error" });

    const result = await inviteMemberAction(input);

    expect(result).toMatchObject({ ok: true, data: { emailSent: false, inviteUrl: null } });
  });

  it("reports a pending invitation for the same address as a conflict", async () => {
    inviteSetup({ error: { message: "duplicate key value", code: "23505" } });

    const result = await inviteMemberAction(input);

    expect(result).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
    expect(mocks.sendEmail).not.toHaveBeenCalled();
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });

  it("hides an unexpected insert error", async () => {
    inviteSetup({ error: { message: "new row violates row-level security policy", code: "42501" } });

    const result = await inviteMemberAction(input);

    expect(result).toMatchObject({ ok: false, error: { code: "INTERNAL" } });
    if (!result.ok) expect(result.error.message).not.toContain("row-level");
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });
});

describe("resendInvitationAction", () => {
  const input = { workspaceSlug: "acme", invitationId: TEST_IDS.invitation };

  it("refuses a signed-out caller, a forbidden role and a bad id", async () => {
    signOut();
    expect(await resendInvitationAction(input)).toMatchObject({ error: { code: "UNAUTHENTICATED" } });

    actAs("viewer", fakeSupabase());
    mocks.getSession.mockResolvedValue(USER);
    expect(await resendInvitationAction(input)).toMatchObject({ error: { code: "FORBIDDEN" } });

    const supabase = fakeSupabase();
    actAs("admin", supabase);
    expect(await resendInvitationAction({ ...input, invitationId: "42" })).toMatchObject({
      error: { code: "VALIDATION" },
    });
    expect(supabase.from).not.toHaveBeenCalled();
  });

  it("is rate limited like a new invitation", async () => {
    actAs("admin", fakeSupabase());
    mocks.rateLimit.mockResolvedValue({ allowed: false, retryAfterSeconds: 30 });
    expect(await resendInvitationAction(input)).toMatchObject({
      error: { code: "RATE_LIMITED", retryAfterSeconds: 30 },
    });
  });

  it("replaces the token, limited to a pending invitation of this workspace", async () => {
    const supabase = fakeSupabase({ workspace_invitations: { data: invitationRow } });
    actAs("owner", supabase);

    const result = await resendInvitationAction(input);

    expect(result).toEqual({ ok: true, data: { emailSent: true, inviteUrl: null } });
    const [query] = supabase.queriesFor("workspace_invitations");
    const update = query?.argsOf("update")?.[0] as Record<string, string>;
    expect(update.token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(new Date(update.expires_at ?? "").getTime()).toBeGreaterThan(Date.now());
    expect(query?.has("eq", "id", TEST_IDS.invitation)).toBe(true);
    expect(query?.has("eq", "workspace_id", TEST_IDS.workspace)).toBe(true);
    expect(query?.has("eq", "status", "pending")).toBe(true);
    expect(mocks.sendEmail).toHaveBeenCalledTimes(1);
    // `invitation.resent` is written by the invitation trigger.
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });

  it("does not email a new link when the database refuses to refresh the invitation", async () => {
    actAs(
      "owner",
      fakeSupabase({
        workspace_invitations: { error: { code: "SF429", message: "LIMIT_REACHED", details: "max_members" } },
      }),
    );

    expect(await resendInvitationAction(input)).toMatchObject({ ok: false, error: { code: "LIMIT_REACHED" } });
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it("answers NOT_FOUND for an invitation of another workspace or one that is not pending", async () => {
    actAs("owner", fakeSupabase({ workspace_invitations: { data: null } }));

    expect(await resendInvitationAction(input)).toMatchObject({ error: { code: "NOT_FOUND" } });
    expect(mocks.sendEmail).not.toHaveBeenCalled();
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });
});

describe("revokeInvitationAction", () => {
  const input = { workspaceSlug: "acme", invitationId: TEST_IDS.invitation };

  it("refuses a signed-out caller, a forbidden role and a bad id", async () => {
    signOut();
    expect(await revokeInvitationAction(input)).toMatchObject({ error: { code: "UNAUTHENTICATED" } });

    actAs("editor", fakeSupabase());
    expect(await revokeInvitationAction(input)).toMatchObject({ error: { code: "FORBIDDEN" } });

    actAs("admin", fakeSupabase());
    expect(await revokeInvitationAction({ workspaceSlug: "acme", invitationId: "" })).toMatchObject({
      error: { code: "VALIDATION" },
    });
  });

  it("revokes a pending invitation of this workspace (the database audits it)", async () => {
    const supabase = fakeSupabase({
      workspace_invitations: {
        data: { id: TEST_IDS.invitation, email: "new.person@example.com", role: "editor" },
      },
    });
    actAs("admin", supabase);

    expect(await revokeInvitationAction(input)).toEqual({ ok: true, data: undefined });

    const [query] = supabase.queriesFor("workspace_invitations");
    expect(query?.argsOf("update")).toEqual([{ status: "revoked" }]);
    expect(query?.has("eq", "workspace_id", TEST_IDS.workspace)).toBe(true);
    expect(query?.has("eq", "status", "pending")).toBe(true);
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });

  it("answers NOT_FOUND when nothing matched", async () => {
    actAs("admin", fakeSupabase({ workspace_invitations: { data: null } }));
    expect(await revokeInvitationAction(input)).toMatchObject({ error: { code: "NOT_FOUND" } });
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });
});

describe("acceptInvitationAction", () => {
  const token = "A".repeat(43);

  it("refuses a signed-out caller", async () => {
    signOut();
    expect(await acceptInvitationAction({ token })).toMatchObject({
      error: { code: "UNAUTHENTICATED" },
    });
    expect(mocks.createClient).not.toHaveBeenCalled();
  });

  it.each([
    ["a short token", { token: "abc" }],
    ["a token with other characters", { token: `${"A".repeat(40)}/..` }],
    ["a missing token", {}],
    ["a number", { token: 12345 }],
  ])("answers %s like an unknown link, without calling the database", async (_label, input) => {
    const result = await acceptInvitationAction(input as { token: string });
    expect(result).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(mocks.createClient).not.toHaveBeenCalled();
  });

  it.each([
    ["NOT_FOUND", "invitation_not_found", "NOT_FOUND", /not valid for the account/i],
    ["CONFLICT", "invitation_expired", "CONFLICT", /expired/i],
    ["CONFLICT", "invitation_revoked", "CONFLICT", /withdrawn/i],
    ["CONFLICT", "invitation_accepted", "CONFLICT", /already been used/i],
    ["NOT_FOUND", "workspace_not_found", "NOT_FOUND", /no longer exists/i],
  ])("maps %s / %s to a clear message", async (message, details, code, text) => {
    const supabase = fakeSupabase({}, { accept_invitation: { error: { message, details } } });
    mocks.createClient.mockResolvedValue(supabase.client);

    const result = await acceptInvitationAction({ token });

    expect(result).toMatchObject({ ok: false, error: { code } });
    if (!result.ok) expect(result.error.message).toMatch(text);
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });

  it("gives a wrong account and an unknown link the same answer", async () => {
    // The database function raises the same error for both; a malformed token joins them.
    const supabase = fakeSupabase(
      {},
      { accept_invitation: { error: { message: "NOT_FOUND", details: "invitation_not_found" } } },
    );
    mocks.createClient.mockResolvedValue(supabase.client);

    const fromDatabase = await acceptInvitationAction({ token });
    const malformed = await acceptInvitationAction({ token: "x" });

    expect(fromDatabase).toEqual(malformed);
  });

  it("joins the workspace through the database function (which audits) and returns the slug", async () => {
    const supabase = fakeSupabase({}, { accept_invitation: { data: "acme" } });
    mocks.createClient.mockResolvedValue(supabase.client);

    const result = await acceptInvitationAction({ token });

    expect(result).toEqual({ ok: true, data: { slug: "acme" } });
    expect(supabase.rpc).toHaveBeenCalledWith("accept_invitation", { p_token: token });
    // `member.joined` is written by accept_invitation itself.
    expect(mocks.logActivity).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/w/acme/team");
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/workspaces");
  });

  it("is rate limited per user before any token is looked up", async () => {
    const supabase = fakeSupabase({}, { accept_invitation: { data: "acme" } });
    mocks.createClient.mockResolvedValue(supabase.client);
    mocks.rateLimit.mockResolvedValue({ allowed: false, retryAfterSeconds: 300 });

    const result = await acceptInvitationAction({ token });

    expect(mocks.rateLimit).toHaveBeenCalledWith("invitationAccept", TEST_IDS.user);
    expect(result).toMatchObject({ ok: false, error: { code: "RATE_LIMITED", retryAfterSeconds: 300 } });
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("explains a full plan when the database has no seat for the new member", async () => {
    const supabase = fakeSupabase({}, { accept_invitation: { error: { message: "LIMIT_REACHED", details: "max_members" } } });
    mocks.createClient.mockResolvedValue(supabase.client);

    const result = await acceptInvitationAction({ token });

    expect(result).toMatchObject({ ok: false, error: { code: "LIMIT_REACHED" } });
    if (!result.ok) expect(result.error.message).toContain("no free seat");
  });
});

describe("changeMemberRoleAction", () => {
  const input = { workspaceSlug: "acme", memberId: TEST_IDS.otherMember, role: "viewer" as const };

  it("refuses a signed-out caller", async () => {
    signOut();
    expect(await changeMemberRoleAction(input)).toMatchObject({ error: { code: "UNAUTHENTICATED" } });
  });

  it.each(["editor", "contributor", "viewer"] as const)("refuses the %s role", async (role) => {
    const supabase = fakeSupabase();
    actAs(role, supabase);
    expect(await changeMemberRoleAction(input)).toMatchObject({ error: { code: "FORBIDDEN" } });
    expect(supabase.from).not.toHaveBeenCalled();
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it.each([
    ["the owner role", { ...input, role: "owner" as never }],
    ["an unknown role", { ...input, role: "boss" as never }],
    ["a member id that is not a UUID", { ...input, memberId: "1 or 1=1" }],
  ])("refuses %s", async (_label, bad) => {
    const supabase = fakeSupabase();
    actAs("owner", supabase);
    expect(await changeMemberRoleAction(bad)).toMatchObject({ error: { code: "VALIDATION" } });
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("answers NOT_FOUND for a member of another workspace", async () => {
    // The lookup is filtered by the workspace of the caller, so a foreign id finds nothing.
    const supabase = fakeSupabase({ workspace_members: { data: null } });
    actAs("owner", supabase);

    expect(await changeMemberRoleAction(input)).toMatchObject({ error: { code: "NOT_FOUND" } });

    const [query] = supabase.queriesFor("workspace_members");
    expect(query?.has("eq", "id", TEST_IDS.otherMember)).toBe(true);
    expect(query?.has("eq", "workspace_id", TEST_IDS.workspace)).toBe(true);
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("does not let an admin change the role of the owner", async () => {
    const supabase = fakeSupabase({ workspace_members: memberRow("owner") });
    actAs("admin", supabase);

    const result = await changeMemberRoleAction(input);

    expect(result).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("does not let anyone change their own role", async () => {
    const supabase = fakeSupabase({ workspace_members: memberRow("admin", { user_id: TEST_IDS.user }) });
    actAs("admin", supabase);

    expect(await changeMemberRoleAction(input)).toMatchObject({ error: { code: "CONFLICT" } });
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("changes the role through the database function and notifies the member", async () => {
    const supabase = fakeSupabase({ workspace_members: memberRow("editor") }, { set_member_role: {} });
    actAs("admin", supabase);

    expect(await changeMemberRoleAction(input)).toEqual({ ok: true, data: undefined });

    expect(supabase.rpc).toHaveBeenCalledWith("set_member_role", {
      p_member_id: TEST_IDS.otherMember,
      p_role: "viewer",
    });
    expect(mocks.notify).toHaveBeenCalledWith(
      [TEST_IDS.otherUser],
      expect.objectContaining({ workspaceId: TEST_IDS.workspace, type: "member.role_changed" }),
    );
    // The database function writes `member.role_changed` itself; no second audit row.
    expect(mocks.logActivity).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/w/acme/team");
  });

  it("does nothing when the role is already the requested one", async () => {
    const supabase = fakeSupabase({ workspace_members: memberRow("viewer") });
    actAs("owner", supabase);
    expect(await changeMemberRoleAction(input)).toEqual({ ok: true, data: undefined });
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("maps a refusal from the database function", async () => {
    const supabase = fakeSupabase(
      { workspace_members: memberRow("editor") },
      { set_member_role: { error: { message: "FORBIDDEN", details: "owner_role_is_fixed" } } },
    );
    actAs("admin", supabase);

    const result = await changeMemberRoleAction(input);

    expect(result).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    expect(mocks.notify).not.toHaveBeenCalled();
  });
});

describe("removeMemberAction", () => {
  const input = { workspaceSlug: "acme", memberId: TEST_IDS.otherMember };

  it("refuses a signed-out caller, a forbidden role and a bad id", async () => {
    signOut();
    expect(await removeMemberAction(input)).toMatchObject({ error: { code: "UNAUTHENTICATED" } });

    const viewerClient = fakeSupabase();
    actAs("viewer", viewerClient);
    expect(await removeMemberAction(input)).toMatchObject({ error: { code: "FORBIDDEN" } });
    expect(viewerClient.rpc).not.toHaveBeenCalled();

    actAs("admin", fakeSupabase());
    expect(await removeMemberAction({ ...input, memberId: "nope" })).toMatchObject({
      error: { code: "VALIDATION" },
    });
  });

  it("answers NOT_FOUND for a member of another workspace", async () => {
    const supabase = fakeSupabase({ workspace_members: { data: null } });
    actAs("admin", supabase);

    expect(await removeMemberAction(input)).toMatchObject({ error: { code: "NOT_FOUND" } });
    expect(supabase.queriesFor("workspace_members")[0]?.has("eq", "workspace_id", TEST_IDS.workspace)).toBe(true);
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("never removes the owner", async () => {
    const supabase = fakeSupabase({ workspace_members: memberRow("owner") });
    actAs("admin", supabase);
    expect(await removeMemberAction(input)).toMatchObject({ error: { code: "FORBIDDEN" } });
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("sends the caller to “leave” instead of removing themselves", async () => {
    const supabase = fakeSupabase({ workspace_members: memberRow("admin", { user_id: TEST_IDS.user }) });
    actAs("admin", supabase);
    expect(await removeMemberAction(input)).toMatchObject({ error: { code: "CONFLICT" } });
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("removes the member and writes the audit entry", async () => {
    const supabase = fakeSupabase({ workspace_members: memberRow("editor") }, { remove_member: {} });
    actAs("admin", supabase);

    expect(await removeMemberAction(input)).toEqual({ ok: true, data: undefined });

    expect(supabase.rpc).toHaveBeenCalledWith("remove_member", { p_member_id: TEST_IDS.otherMember });
    expect(mocks.logActivity).toHaveBeenCalledWith(
      state.ctx,
      "member.removed",
      { type: "workspace_member", id: TEST_IDS.otherMember },
      { user_id: TEST_IDS.otherUser, role: "editor" },
    );
  });

  it("maps a refusal from the database function and writes no audit entry", async () => {
    const supabase = fakeSupabase(
      { workspace_members: memberRow("editor") },
      { remove_member: { error: { message: "NOT_FOUND", details: "member_not_found" } } },
    );
    actAs("admin", supabase);

    expect(await removeMemberAction(input)).toMatchObject({ error: { code: "NOT_FOUND" } });
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });
});

describe("leaveWorkspaceAction", () => {
  const input = { workspaceSlug: "acme" };

  it("refuses a signed-out caller and a non-member", async () => {
    signOut();
    expect(await leaveWorkspaceAction(input)).toMatchObject({ error: { code: "UNAUTHENTICATED" } });

    actAs("viewer", fakeSupabase());
    expect(await leaveWorkspaceAction({ workspaceSlug: "globex" })).toMatchObject({
      error: { code: "NOT_FOUND" },
    });
  });

  it("answers NOT_FOUND for input without a usable slug", async () => {
    actAs("viewer", fakeSupabase());
    expect(await leaveWorkspaceAction({ workspaceSlug: 7 } as never)).toMatchObject({
      error: { code: "NOT_FOUND" },
    });
  });

  it("does not let the owner leave", async () => {
    const supabase = fakeSupabase();
    actAs("owner", supabase);

    const result = await leaveWorkspaceAction(input);

    expect(result).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
    expect(supabase.from).not.toHaveBeenCalled();
    expect(mocks.redirect).not.toHaveBeenCalled();
  });

  it("deletes only the row of the caller, audits and redirects to the workspace list", async () => {
    const supabase = fakeSupabase({ workspace_members: { count: 1 }, profiles: {} });
    actAs("editor", supabase);

    await expect(leaveWorkspaceAction(input)).rejects.toMatchObject({ url: "/workspaces" });

    const [query] = supabase.queriesFor("workspace_members");
    expect(query?.argsOf("delete")).toEqual([{ count: "exact" }]);
    expect(query?.has("eq", "id", TEST_IDS.member)).toBe(true);
    expect(query?.has("eq", "workspace_id", TEST_IDS.workspace)).toBe(true);
    expect(query?.has("eq", "user_id", TEST_IDS.user)).toBe(true);
    expect(mocks.logActivity).toHaveBeenCalledWith(
      state.ctx,
      "member.left",
      { type: "workspace_member", id: TEST_IDS.member },
      { role: "editor" },
    );
  });

  it("reports a conflict when no row was deleted", async () => {
    const supabase = fakeSupabase({ workspace_members: { count: 0 } });
    actAs("editor", supabase);

    expect(await leaveWorkspaceAction(input)).toMatchObject({ error: { code: "CONFLICT" } });
    expect(mocks.redirect).not.toHaveBeenCalled();
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });
});

describe("transferOwnershipAction", () => {
  const input = { workspaceSlug: "acme", memberId: TEST_IDS.otherMember, confirm: true as const };

  it("refuses a signed-out caller", async () => {
    signOut();
    expect(await transferOwnershipAction(input)).toMatchObject({ error: { code: "UNAUTHENTICATED" } });
  });

  it.each(["admin", "editor", "contributor", "viewer"] as const)(
    "refuses the %s role: only the owner transfers ownership",
    async (role) => {
      const supabase = fakeSupabase();
      actAs(role, supabase);
      expect(await transferOwnershipAction(input)).toMatchObject({ error: { code: "FORBIDDEN" } });
      expect(supabase.rpc).not.toHaveBeenCalled();
    },
  );

  it("needs the confirmation", async () => {
    const supabase = fakeSupabase();
    actAs("owner", supabase);

    const result = await transferOwnershipAction({ ...input, confirm: false as never });

    expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("answers NOT_FOUND for a member of another workspace", async () => {
    const supabase = fakeSupabase({ workspace_members: { data: null } });
    actAs("owner", supabase);
    expect(await transferOwnershipAction(input)).toMatchObject({ error: { code: "NOT_FOUND" } });
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("refuses a suspended member and the owner themselves", async () => {
    const suspended = fakeSupabase({ workspace_members: memberRow("admin", { status: "suspended" }) });
    actAs("owner", suspended);
    expect(await transferOwnershipAction(input)).toMatchObject({ error: { code: "CONFLICT" } });

    const self = fakeSupabase({ workspace_members: memberRow("owner", { user_id: TEST_IDS.user }) });
    actAs("owner", self);
    expect(await transferOwnershipAction(input)).toMatchObject({ error: { code: "CONFLICT" } });
    expect(self.rpc).not.toHaveBeenCalled();
  });

  it("transfers through set_member_role('owner') and notifies the new owner", async () => {
    const supabase = fakeSupabase({ workspace_members: memberRow("admin") }, { set_member_role: {} });
    actAs("owner", supabase);

    expect(await transferOwnershipAction(input)).toEqual({ ok: true, data: undefined });

    expect(supabase.rpc).toHaveBeenCalledWith("set_member_role", {
      p_member_id: TEST_IDS.otherMember,
      p_role: "owner",
    });
    expect(mocks.notify).toHaveBeenCalledWith(
      [TEST_IDS.otherUser],
      expect.objectContaining({ type: "workspace.ownership_transferred" }),
    );
    // Written by the database function in the same transaction.
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });

  it("maps a refusal from the database function", async () => {
    const supabase = fakeSupabase(
      { workspace_members: memberRow("admin") },
      { set_member_role: { error: { message: "FORBIDDEN", details: "only_owner_transfers_ownership" } } },
    );
    actAs("owner", supabase);

    const result = await transferOwnershipAction(input);
    expect(result).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    if (!result.ok) expect(result.error.message).toMatch(/only the owner/i);
  });
});
