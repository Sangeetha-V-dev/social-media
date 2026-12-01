// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authorizeAction: vi.fn(),
  requireWorkspacePermission: vi.fn(),
  logActivity: vi.fn(),
  rateLimit: vi.fn(),
  assertWithinLimit: vi.fn(),
  listWorkspaceMembers: vi.fn(),
  revalidatePath: vi.fn(),
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/dal/workspace", () => ({
  authorizeAction: mocks.authorizeAction,
  requireWorkspacePermission: mocks.requireWorkspacePermission,
}));
vi.mock("@/lib/audit/log", () => ({ logActivity: mocks.logActivity }));
vi.mock("@/lib/security/rate-limit", () => ({ rateLimit: mocks.rateLimit }));
vi.mock("@/features/billing/limits", () => ({ assertWithinLimit: mocks.assertWithinLimit }));
vi.mock("@/features/team/queries", () => ({ listWorkspaceMembers: mocks.listWorkspaceMembers }));
vi.mock("@/lib/ai/registry", () => ({ getAIAvailability: () => ({ available: false, reason: "missing_key" }) }));
vi.mock("@/lib/logger", () => ({ logger: mocks.logger }));

import {
  authorizeWith,
  fakeContext,
  fakeSupabase,
  TEST_IDS,
  type AuthState,
  type FakeResult,
  type FakeSupabase,
} from "@/features/workspaces/test-support";
import type { WorkflowDefinitionInput } from "@/lib/automations/definition";
import type { Role } from "@/lib/dal/permissions";

import {
  activateWorkflowAction,
  createWorkflowAction,
  deleteWorkflowAction,
  disableAutoSendAction,
  enableAutoSendAction,
  listRunsAction,
  pauseWorkflowAction,
  testWorkflowAction,
  updateWorkflowAction,
} from "./actions";

const WORKFLOW = "22222222-0000-4000-8000-000000000001";
const FACEBOOK = "aaaaaaaa-0000-4000-8000-0000000000a1";
const YOUTUBE = "aaaaaaaa-0000-4000-8000-0000000000a4";
const X_ACCOUNT = "aaaaaaaa-0000-4000-8000-0000000000a9";
const COMMENT = "cccccccc-0000-4000-8000-000000000001";

const state: AuthState = { signedIn: true, ctx: null };

function actAs(role: Role, tables: Record<string, FakeResult | FakeResult[]> = {}, rpcs: Record<string, FakeResult | FakeResult[]> = {}): FakeSupabase {
  const supabase = fakeSupabase(tables, rpcs);
  state.signedIn = true;
  state.ctx = fakeContext(role, supabase.client);
  return supabase;
}

const notifyAndAssign: WorkflowDefinitionInput = {
  trigger: { type: "comment_received" },
  conditions: [{ type: "sentiment", sentiments: ["negative"] }],
  actions: [
    { type: "create_notification", recipients: "admins", title: "Negative comment" },
    { type: "assign_to_member", userId: TEST_IDS.user },
  ],
};

const templateReply: WorkflowDefinitionInput = {
  trigger: { type: "comment_received" },
  conditions: [],
  actions: [{ type: "send_template_reply", text: "Thanks for your comment!" }],
};

const messageReply: WorkflowDefinitionInput = {
  trigger: { type: "message_received" },
  conditions: [{ type: "account", accountIds: [YOUTUBE] }],
  actions: [{ type: "send_template_reply", text: "Thanks for your message!" }],
};

function workflowRow(definition: WorkflowDefinitionInput, overrides: Record<string, unknown> = {}): FakeResult {
  const { type, ...config } = definition.trigger as { type: string } & Record<string, unknown>;
  return {
    data: {
      id: WORKFLOW,
      name: "Negative comments",
      description: null,
      status: "draft",
      trigger_type: type,
      trigger_config: config,
      conditions: definition.conditions,
      actions: definition.actions,
      auto_send_enabled: false,
      auto_send_daily_cap: null,
      auto_send_enabled_at: null,
      definition_version: 1,
      consecutive_failures: 0,
      last_run_at: null,
      created_at: "2026-11-30T10:00:00.000Z",
      updated_at: "2026-11-30T10:00:00.000Z",
      ...overrides,
    },
  };
}

const account = (id: string, platform: string, name: string) => ({ id, platform, display_name: name, status: "active", capabilities: {} });
const ACCOUNTS: FakeResult = { data: [account(FACEBOOK, "facebook", "Acme Page"), account(YOUTUBE, "youtube", "Acme Channel")] };
const FACEBOOK_ONLY: FakeResult = { data: [account(FACEBOOK, "facebook", "Acme Page")] };

const ref = { workspaceSlug: "acme", workflowId: WORKFLOW };
const create = { workspaceSlug: "acme", name: "Negative comments", definition: notifyAndAssign };

const WRITES = ["insert", "update", "upsert", "delete"];

function expectNoWrites(supabase: FakeSupabase) {
  for (const { query } of supabase.queries) {
    for (const method of WRITES) expect(query.argsOf(method)).toBeUndefined();
  }
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.authorizeAction.mockImplementation(authorizeWith(state));
  mocks.assertWithinLimit.mockResolvedValue({ ok: true, metric: "automations", limit: 10, used: 1, planName: "Pro" });
  mocks.logActivity.mockResolvedValue(true);
  mocks.rateLimit.mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
  mocks.listWorkspaceMembers.mockResolvedValue([
    { memberId: TEST_IDS.member, userId: TEST_IDS.user, role: "owner", status: "active", joinedAt: "", fullName: "Olivia Owner", avatarUrl: null, email: null, isSelf: true },
  ]);
});

const ALL_ACTIONS = [
  ["createWorkflowAction", createWorkflowAction, create],
  ["updateWorkflowAction", updateWorkflowAction, { ...ref, name: "Renamed" }],
  ["activateWorkflowAction", activateWorkflowAction, ref],
  ["pauseWorkflowAction", pauseWorkflowAction, ref],
  ["deleteWorkflowAction", deleteWorkflowAction, ref],
  ["testWorkflowAction", testWorkflowAction, { ...ref, event: { kind: "sample" } }],
  ["enableAutoSendAction", enableAutoSendAction, { ...ref, dailyCap: 10, acknowledgeRisk: true }],
  ["disableAutoSendAction", disableAutoSendAction, ref],
  ["listRunsAction", listRunsAction, ref],
] as const;

describe("every automation action is a public endpoint", () => {
  it.each(ALL_ACTIONS)("%s answers UNAUTHENTICATED when signed out and touches nothing", async (_name, action, input) => {
    const supabase = actAs("owner");
    state.signedIn = false;

    const result = await action(input);

    expect(result).toMatchObject({ ok: false, error: { code: "UNAUTHENTICATED" } });
    expect(supabase.from).not.toHaveBeenCalled();
    expect(supabase.rpc).not.toHaveBeenCalled();
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });

  it.each(ALL_ACTIONS.flatMap(([name, action, input]) => (["editor", "contributor", "viewer"] as const).map((role) => [name, role, action, input] as const)))(
    "%s answers FORBIDDEN to a %s and touches nothing",
    async (_name, role, action, input) => {
      const supabase = actAs(role);

      const result = await action(input);

      expect(result).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
      expect(supabase.from).not.toHaveBeenCalled();
      expect(supabase.rpc).not.toHaveBeenCalled();
      expect(mocks.logActivity).not.toHaveBeenCalled();
    },
  );

  it.each(ALL_ACTIONS)("%s answers NOT_FOUND for a workspace the caller is not in", async (_name, action, input) => {
    const supabase = actAs("owner");
    const result = await action({ ...input, workspaceSlug: "globex" });
    expect(result).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(supabase.from).not.toHaveBeenCalled();
  });

  it.each([
    ["createWorkflowAction without a name", createWorkflowAction, { ...create, name: "  " }],
    ["createWorkflowAction with an unknown action type", createWorkflowAction, { ...create, definition: { ...notifyAndAssign, actions: [{ type: "http_request", url: "https://x.test" }] } }],
    ["createWorkflowAction with no actions", createWorkflowAction, { ...create, definition: { ...notifyAndAssign, actions: [] } }],
    ["createWorkflowAction trying to switch approval off", createWorkflowAction, { ...create, requiresApproval: false }],
    ["createWorkflowAction trying to set auto-send", createWorkflowAction, { ...create, autoSendEnabled: true }],
    ["updateWorkflowAction with an id that is not a UUID", updateWorkflowAction, { workspaceSlug: "acme", workflowId: "1,workspace_id.neq.x", name: "x" }],
    ["updateWorkflowAction with nothing to change", updateWorkflowAction, ref],
    ["updateWorkflowAction trying to set the status", updateWorkflowAction, { ...ref, status: "active" }],
    ["activateWorkflowAction without an id", activateWorkflowAction, { workspaceSlug: "acme" }],
    ["pauseWorkflowAction with an id that is not a UUID", pauseWorkflowAction, { workspaceSlug: "acme", workflowId: "42" }],
    ["deleteWorkflowAction with an id that is not a UUID", deleteWorkflowAction, { workspaceSlug: "acme", workflowId: { $ne: "" } }],
    ["testWorkflowAction without an event", testWorkflowAction, ref],
    ["testWorkflowAction with an unknown event kind", testWorkflowAction, { ...ref, event: { kind: "live" } }],
    ["enableAutoSendAction without a daily limit", enableAutoSendAction, { ...ref, acknowledgeRisk: true }],
    ["enableAutoSendAction with a limit of 0", enableAutoSendAction, { ...ref, dailyCap: 0, acknowledgeRisk: true }],
    ["enableAutoSendAction with a limit that is not a whole number", enableAutoSendAction, { ...ref, dailyCap: 2.5, acknowledgeRisk: true }],
    ["enableAutoSendAction with a limit above the maximum", enableAutoSendAction, { ...ref, dailyCap: 10_001, acknowledgeRisk: true }],
    ["enableAutoSendAction without the risk confirmation", enableAutoSendAction, { ...ref, dailyCap: 10, acknowledgeRisk: false }],
    ["disableAutoSendAction with an id that is not a UUID", disableAutoSendAction, { workspaceSlug: "acme", workflowId: "x" }],
  ])("%s answers VALIDATION and changes nothing", async (_label, action, input) => {
    const supabase = actAs("owner");

    const result = await action(input);

    expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    expect(supabase.from).not.toHaveBeenCalled();
    expect(supabase.rpc).not.toHaveBeenCalled();
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });
});

describe("createWorkflowAction", () => {
  it.each(["owner", "admin"] as const)("lets an %s save a draft that needs approval, and audits it", async (role) => {
    const supabase = actAs(role, { automation_workflows: { data: { id: WORKFLOW } } });

    const result = await createWorkflowAction(create);

    expect(result).toEqual({ ok: true, data: { workflowId: WORKFLOW } });
    const inserted = supabase.queriesFor("automation_workflows")[0]?.argsOf("insert")?.[0];
    expect(inserted).toEqual({
      workspace_id: TEST_IDS.workspace,
      name: "Negative comments",
      description: null,
      status: "draft",
      trigger_type: "comment_received",
      trigger_config: {},
      conditions: notifyAndAssign.conditions,
      actions: notifyAndAssign.actions,
      requires_approval: true,
      created_by: TEST_IDS.user,
    });
    expect(mocks.assertWithinLimit).toHaveBeenCalledWith(state.ctx, "automations");
    // `automation.created` is written by the workflow trigger in the same transaction.
    expect(mocks.logActivity).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/w/acme/automations");
  });

  it.each([
    ["createWorkflowAction", () => createWorkflowAction(create)],
    ["updateWorkflowAction", () => updateWorkflowAction({ ...ref, name: "Renamed" })],
    ["activateWorkflowAction", () => activateWorkflowAction(ref)],
  ])("%s is rate limited per user before anything is read or written", async (_name, run) => {
    const supabase = actAs("owner");
    mocks.rateLimit.mockResolvedValue({ allowed: false, retryAfterSeconds: 12 });

    expect(await run()).toMatchObject({ ok: false, error: { code: "RATE_LIMITED", retryAfterSeconds: 12 } });
    expect(mocks.rateLimit).toHaveBeenCalledWith("automationWrite", TEST_IDS.user);
    expect(supabase.from).not.toHaveBeenCalled();
  });

  it("reports step errors by their path, for the builder", async () => {
    actAs("owner");
    const result = await createWorkflowAction({
      ...create,
      definition: { ...notifyAndAssign, actions: [{ type: "send_template_reply", text: "" }] },
    });
    expect(result).toMatchObject({ ok: false, error: { fieldErrors: { "definition.actions.0.text": ["The reply text cannot be empty."] } } });
  });

  it("refuses at the plan limit and inserts nothing", async () => {
    const supabase = actAs("owner");
    mocks.assertWithinLimit.mockResolvedValue({ ok: false, error: { code: "LIMIT_REACHED", message: "The Free plan allows 1 automations." } });

    const result = await createWorkflowAction(create);

    expect(result).toMatchObject({ ok: false, error: { code: "LIMIT_REACHED" } });
    expect(supabase.from).not.toHaveBeenCalled();
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });

  it("answers INTERNAL without database text when the insert fails", async () => {
    actAs("owner", { automation_workflows: { error: { message: "violates check constraint automation_workflows_approval_check", code: "23514" } } });
    const result = await createWorkflowAction(create);
    expect(result).toMatchObject({ ok: false, error: { code: "INTERNAL" } });
    expect(JSON.stringify(result)).not.toContain("constraint");
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });
});

describe("updateWorkflowAction", () => {
  it("saves the new steps and bumps the version (the database audits the change)", async () => {
    const supabase = actAs("admin", {
      automation_workflows: [workflowRow(notifyAndAssign), workflowRow(templateReply, { definition_version: 2, name: "Renamed" })],
    });

    const result = await updateWorkflowAction({ ...ref, name: "Renamed", definition: templateReply });

    expect(result).toMatchObject({ ok: true, data: { id: WORKFLOW, name: "Renamed" } });
    const update = supabase.queriesFor("automation_workflows")[1];
    expect(update?.argsOf("update")?.[0]).toEqual({
      name: "Renamed",
      trigger_type: "comment_received",
      trigger_config: {},
      conditions: [],
      actions: templateReply.actions,
      definition_version: 2,
    });
    expect(update?.has("eq", "workspace_id", TEST_IDS.workspace)).toBe(true);
    expect(update?.has("eq", "id", WORKFLOW)).toBe(true);
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });

  it("answers NOT_FOUND for a workflow of another workspace", async () => {
    const supabase = actAs("owner", { automation_workflows: { data: null } });
    const result = await updateWorkflowAction({ ...ref, name: "x" });
    expect(result).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(supabase.queriesFor("automation_workflows")[0]?.has("eq", "workspace_id", TEST_IDS.workspace)).toBe(true);
    expect(supabase.queriesFor("automation_workflows")).toHaveLength(1);
  });

  it("refuses steps an ACTIVE workflow's accounts cannot do", async () => {
    const supabase = actAs("owner", { automation_workflows: workflowRow(notifyAndAssign, { status: "active" }), social_accounts: ACCOUNTS });

    const result = await updateWorkflowAction({ ...ref, definition: messageReply });

    expect(result).toMatchObject({ ok: false, error: { code: "NOT_SUPPORTED" } });
    expect(supabase.queriesFor("automation_workflows")).toHaveLength(1);
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });

  it("saves changed steps of a workflow with auto-send and returns it with auto-send off, as the database left it", async () => {
    const changed = { ...templateReply, actions: [{ type: "send_template_reply" as const, text: "New text" }] };
    const supabase = actAs("owner", {
      automation_workflows: [
        workflowRow(templateReply, { auto_send_enabled: true, auto_send_daily_cap: 5 }),
        // What the row looks like after the trigger: the opt-in is cleared.
        workflowRow(changed, { auto_send_enabled: false, auto_send_daily_cap: null, definition_version: 2 }),
      ],
      social_accounts: ACCOUNTS,
    });

    const result = await updateWorkflowAction({ ...ref, definition: changed });

    expect(result).toMatchObject({ ok: true, data: { autoSend: { enabled: false, dailyCap: null } } });
    // The action never writes the auto-send columns itself.
    const update = supabase.queriesFor("automation_workflows")[1]?.argsOf("update")?.[0] as Record<string, unknown>;
    expect(Object.keys(update).some((key) => key.startsWith("auto_send") || key === "requires_approval")).toBe(false);
  });
});

describe("activateWorkflowAction", () => {
  it("activates a workflow whose steps every targeted account supports (the database audits it)", async () => {
    const supabase = actAs("owner", { automation_workflows: [workflowRow(notifyAndAssign), { data: [{ id: WORKFLOW }] }], social_accounts: ACCOUNTS });

    const result = await activateWorkflowAction(ref);

    expect(result).toEqual({ ok: true, data: undefined });
    const update = supabase.queriesFor("automation_workflows")[1];
    expect(update?.argsOf("update")?.[0]).toEqual({ status: "active" });
    expect(update?.has("eq", "workspace_id", TEST_IDS.workspace)).toBe(true);
    expect(mocks.assertWithinLimit).toHaveBeenCalledWith(state.ctx, "automations", 0);
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });

  it("passes on the plan limit of the database when the activation is refused there", async () => {
    actAs("owner", {
      automation_workflows: [
        workflowRow(notifyAndAssign),
        { error: { code: "SF429", message: "LIMIT_REACHED", details: "max_automations" } },
      ],
      social_accounts: ACCOUNTS,
    });

    const result = await activateWorkflowAction(ref);

    expect(result).toMatchObject({ ok: false, error: { code: "LIMIT_REACHED" } });
    if (!result.ok) expect(result.error.message).toContain("as many automations as its plan allows");
  });

  it("refuses with the reason when a targeted account's platform cannot do a step", async () => {
    const supabase = actAs("owner", { automation_workflows: workflowRow(messageReply), social_accounts: ACCOUNTS });

    const result = await activateWorkflowAction(ref);

    expect(result).toMatchObject({ ok: false, error: { code: "NOT_SUPPORTED" } });
    if (!result.ok) {
      expect(result.error.message).toContain("Acme Channel");
      expect(result.error.fieldErrors?.["definition.actions.0"]?.[0]).toContain("YouTube has no messaging API");
    }
    expect(supabase.queriesFor("automation_workflows")).toHaveLength(1);
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });

  it("refuses when no connected account can deliver the trigger", async () => {
    actAs("owner", { automation_workflows: workflowRow(notifyAndAssign), social_accounts: { data: [] } });
    const result = await activateWorkflowAction(ref);
    expect(result).toMatchObject({ ok: false, error: { code: "NOT_SUPPORTED" } });
  });

  it("refuses when the member of an assignment left the workspace", async () => {
    actAs("owner", { automation_workflows: workflowRow(notifyAndAssign), social_accounts: ACCOUNTS });
    mocks.listWorkspaceMembers.mockResolvedValue([]);
    const result = await activateWorkflowAction(ref);
    expect(result).toMatchObject({ ok: false, error: { code: "NOT_SUPPORTED" } });
  });

  it("refuses while the workspace is over the plan limit", async () => {
    const supabase = actAs("owner", { automation_workflows: workflowRow(notifyAndAssign), social_accounts: ACCOUNTS });
    mocks.assertWithinLimit.mockResolvedValue({ ok: false, error: { code: "LIMIT_REACHED", message: "The Free plan allows 1 automations." } });

    const result = await activateWorkflowAction(ref);

    expect(result).toMatchObject({ ok: false, error: { code: "LIMIT_REACHED" } });
    expect(supabase.queriesFor("automation_workflows")).toHaveLength(1);
  });

  it("refuses a stored definition that does not validate", async () => {
    actAs("owner", { automation_workflows: workflowRow({ ...notifyAndAssign, actions: [] }) });
    expect(await activateWorkflowAction(ref)).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
  });
});

describe("pauseWorkflowAction and deleteWorkflowAction", () => {
  it("pauses an active workflow (the database audits it)", async () => {
    const supabase = actAs("admin", { automation_workflows: [workflowRow(notifyAndAssign, { status: "active" }), { data: [{ id: WORKFLOW }] }] });
    expect(await pauseWorkflowAction(ref)).toEqual({ ok: true, data: undefined });
    expect(supabase.queriesFor("automation_workflows")[1]?.argsOf("update")?.[0]).toEqual({ status: "paused" });
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });

  it("does not pause a draft", async () => {
    actAs("admin", { automation_workflows: workflowRow(notifyAndAssign) });
    expect(await pauseWorkflowAction(ref)).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
  });

  it("deletes inside the workspace (the database audits it)", async () => {
    const supabase = actAs("owner", { automation_workflows: { data: [{ id: WORKFLOW, name: "Negative comments" }] } });
    expect(await deleteWorkflowAction(ref)).toEqual({ ok: true, data: undefined });
    const query = supabase.queriesFor("automation_workflows")[0];
    expect(query?.argsOf("delete")).toBeDefined();
    expect(query?.has("eq", "workspace_id", TEST_IDS.workspace)).toBe(true);
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });

  it("answers NOT_FOUND when nothing was deleted", async () => {
    actAs("owner", { automation_workflows: { data: [] } });
    expect(await deleteWorkflowAction(ref)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });
});

describe("testWorkflowAction (dry run)", () => {
  it("shows each step's result for a sample and writes, sends and calls nothing", async () => {
    const supabase = actAs("owner", { automation_workflows: workflowRow(notifyAndAssign), social_accounts: ACCOUNTS });

    const result = await testWorkflowAction({ ...ref, event: { kind: "sample", text: "This is terrible", sentiment: "negative" } });

    expect(result).toMatchObject({
      ok: true,
      data: {
        conditionsMatched: true,
        nothingSent: true,
        steps: [
          { kind: "conditions", type: "sentiment", outcome: "matched" },
          { kind: "action", index: 0, type: "create_notification", outcome: "would_run", message: "Would notify the owners and admins." },
          { kind: "action", index: 1, type: "assign_to_member", outcome: "would_run" },
        ],
      },
    });
    expectNoWrites(supabase);
    expect(supabase.rpc).not.toHaveBeenCalled();
    expect(mocks.logActivity).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("stops at the conditions when the sample does not match", async () => {
    actAs("owner", { automation_workflows: workflowRow(notifyAndAssign), social_accounts: ACCOUNTS });
    const result = await testWorkflowAction({ ...ref, event: { kind: "sample", sentiment: "positive" } });
    expect(result).toMatchObject({ ok: true, data: { conditionsMatched: false, steps: [{ outcome: "not_matched" }] } });
    if (result.ok) expect(result.data.steps).toHaveLength(1);
  });

  it.each([
    ["without the opt-in: would wait for approval", {}, "would_wait"],
    ["with the opt-in: would send, but sends nothing in the test", { auto_send_enabled: true, auto_send_daily_cap: 5 }, "would_run"],
  ])("a reply step %s", async (_label, overrides, outcome) => {
    const supabase = actAs("owner", { automation_workflows: workflowRow(templateReply, overrides), social_accounts: FACEBOOK_ONLY });

    const result = await testWorkflowAction({ ...ref, event: { kind: "sample", text: "Hello" } });

    expect(result).toMatchObject({ ok: true, data: { steps: [{ type: "send_template_reply", outcome }] } });
    // No suggestion row, no rate-limit counter, no adapter: only reads happened.
    expect(supabase.queries.map((entry) => entry.table).sort()).toEqual(["automation_workflows", "social_accounts"]);
    expectNoWrites(supabase);
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("uses a chosen recent comment, read inside the workspace", async () => {
    const supabase = actAs("owner", {
      automation_workflows: workflowRow(notifyAndAssign),
      social_accounts: ACCOUNTS,
      comments: {
        data: {
          id: COMMENT, social_account_id: FACEBOOK, external_comment_id: "ext-1", external_post_id: "post-1", author_external_id: "u1",
          author_name: "Sam", body: "Awful <img src=x onerror=alert(1)>", sentiment: "negative", platform_created_at: "2026-11-30T09:00:00.000Z",
        },
      },
    });

    const result = await testWorkflowAction({ ...ref, event: { kind: "recent", entityId: COMMENT } });

    expect(result).toMatchObject({ ok: true, data: { conditionsMatched: true } });
    const query = supabase.queriesFor("comments")[0];
    expect(query?.has("eq", "workspace_id", TEST_IDS.workspace)).toBe(true);
    expect(query?.has("eq", "id", COMMENT)).toBe(true);
    // The untrusted comment text never appears in a step message.
    expect(JSON.stringify(result)).not.toContain("onerror");
    expectNoWrites(supabase);
  });

  it("answers NOT_FOUND for a recent event that is not in this workspace", async () => {
    actAs("owner", { automation_workflows: workflowRow(notifyAndAssign), social_accounts: ACCOUNTS, comments: { data: null } });
    expect(await testWorkflowAction({ ...ref, event: { kind: "recent", entityId: COMMENT } })).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  });
});

describe("enableAutoSendAction", () => {
  const input = { ...ref, dailyCap: 25, acknowledgeRisk: true };

  it.each(["owner", "admin"] as const)("lets an %s opt in through the audited database function", async (role) => {
    const supabase = actAs(role, { automation_workflows: workflowRow(templateReply), social_accounts: FACEBOOK_ONLY }, { enable_workflow_auto_send: {} });

    const result = await enableAutoSendAction(input);

    expect(result).toEqual({ ok: true, data: undefined });
    expect(supabase.rpc).toHaveBeenCalledWith("enable_workflow_auto_send", { p_workflow_id: WORKFLOW, p_daily_cap: 25 });
    // The function writes the audit entry itself; the columns are never written from here.
    expectNoWrites(supabase);
    expect(supabase.queriesFor("automation_workflows")[0]?.has("eq", "workspace_id", TEST_IDS.workspace)).toBe(true);
  });

  it.each([
    ["YouTube", [account(YOUTUBE, "youtube", "Acme Channel")]],
    ["LinkedIn", [account(YOUTUBE, "linkedin", "Acme on LinkedIn")]],
    ["a mix that includes YouTube", [account(FACEBOOK, "facebook", "Acme Page"), account(YOUTUBE, "youtube", "Acme Channel")]],
  ])("refuses for %s and never calls the function", async (_label, accounts) => {
    const supabase = actAs("owner", { automation_workflows: workflowRow(templateReply), social_accounts: { data: accounts } });

    const result = await enableAutoSendAction(input);

    expect(result).toMatchObject({ ok: false, error: { code: "NOT_SUPPORTED" } });
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("never allows it for X", async () => {
    const supabase = actAs("owner", {
      automation_workflows: workflowRow({ ...templateReply, conditions: [{ type: "platform", platforms: ["x"] }] }),
      social_accounts: { data: [account(X_ACCOUNT, "x", "Acme on X")] },
    });
    const result = await enableAutoSendAction(input);
    expect(result).toMatchObject({ ok: false, error: { code: "NOT_SUPPORTED" } });
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("allows it when a condition narrows the workflow to allowed platforms", async () => {
    const supabase = actAs(
      "owner",
      { automation_workflows: workflowRow({ ...templateReply, conditions: [{ type: "platform", platforms: ["facebook"] }] }), social_accounts: ACCOUNTS },
      { enable_workflow_auto_send: {} },
    );
    expect(await enableAutoSendAction(input)).toMatchObject({ ok: true });
    expect(supabase.rpc).toHaveBeenCalledTimes(1);
  });

  it("refuses a workflow that sends nothing", async () => {
    const supabase = actAs("owner", { automation_workflows: workflowRow(notifyAndAssign), social_accounts: FACEBOOK_ONLY });
    expect(await enableAutoSendAction(input)).toMatchObject({ ok: false, error: { code: "NOT_SUPPORTED" } });
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("answers NOT_FOUND for a workflow of another workspace without calling the function", async () => {
    const supabase = actAs("owner", { automation_workflows: { data: null } });
    expect(await enableAutoSendAction(input)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("maps the function's own refusal", async () => {
    actAs("admin", { automation_workflows: workflowRow(templateReply), social_accounts: FACEBOOK_ONLY }, { enable_workflow_auto_send: { error: { message: "FORBIDDEN", details: "role_not_allowed", code: "42501" } } });
    expect(await enableAutoSendAction(input)).toMatchObject({
      ok: false,
      error: { code: "FORBIDDEN", message: "Only owners and admins can change sending without approval." },
    });
  });
});

describe("disableAutoSendAction", () => {
  it("switches it off through the audited database function", async () => {
    const supabase = actAs("admin", { automation_workflows: workflowRow(templateReply, { auto_send_enabled: true, auto_send_daily_cap: 5 }) }, { disable_workflow_auto_send: {} });
    expect(await disableAutoSendAction(ref)).toEqual({ ok: true, data: undefined });
    expect(supabase.rpc).toHaveBeenCalledWith("disable_workflow_auto_send", { p_workflow_id: WORKFLOW });
    expectNoWrites(supabase);
  });
});

describe("listRunsAction", () => {
  it("returns a page of runs of the workspace's workflow, with untrusted stored steps validated", async () => {
    const supabase = actAs("owner", {
      automation_runs: {
        data: [
          {
            id: "11111111-0000-4000-8000-000000000001", status: "skipped", trigger_event: { type: "comment_received" },
            steps: [{ kind: "conditions", index: -1, type: "conditions", status: "skipped", message: "The sentiment is positive, which is not in the list.", at: "2026-11-30T10:00:00.000Z" }],
            error_message: "Conditions not met", created_at: "2026-11-30T10:00:00.000Z", started_at: "2026-11-30T10:00:01.000Z", finished_at: "2026-11-30T10:00:02.000Z",
          },
          { id: "11111111-0000-4000-8000-000000000002", status: "weird", trigger_event: null, steps: { not: "an array" }, error_message: null, created_at: "2026-11-30T09:00:00.000Z", started_at: null, finished_at: null },
        ],
      },
    });

    const result = await listRunsAction(ref);

    expect(result).toMatchObject({
      ok: true,
      data: { nextCursor: null, items: [{ status: "skipped", triggerLabel: "A comment" }, { status: "failed", triggerLabel: "Event", steps: [] }] },
    });
    const query = supabase.queriesFor("automation_runs")[0];
    expect(query?.has("eq", "workspace_id", TEST_IDS.workspace)).toBe(true);
    expect(query?.has("eq", "workflow_id", WORKFLOW)).toBe(true);
  });
});
