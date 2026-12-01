// @vitest-environment node
import { describe, expect, it } from "vitest";

import { DEFINITION_LIMITS } from "./constants";
import {
  ACTION_TYPES,
  definitionFromColumns,
  definitionSendsExternally,
  definitionToColumns,
  isOutboundAction,
  OUTBOUND_ACTION_TYPES,
  workflowDefinitionSchema,
  type WorkflowDefinitionInput,
} from "./definition";

const USER = "a0000000-0000-4000-8000-000000000001";
const ACCOUNT = "aaaaaaaa-0000-4000-8000-0000000000a1";

const valid: WorkflowDefinitionInput = {
  trigger: { type: "comment_received" },
  conditions: [
    { type: "sentiment", sentiments: ["negative"] },
    { type: "keyword", keywords: ["refund", "broken"] },
    { type: "time_of_day", from: "08:00", to: "18:00" },
  ],
  actions: [
    { type: "create_notification", recipients: "admins", title: "Negative comment" },
    { type: "assign_to_member", userId: USER },
  ],
};

function issues(input: unknown): string[] {
  const parsed = workflowDefinitionSchema.safeParse(input);
  return parsed.success ? [] : parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
}

describe("workflowDefinitionSchema", () => {
  it("accepts a valid definition and keeps it unchanged", () => {
    const parsed = workflowDefinitionSchema.parse(valid);
    expect(parsed).toEqual(valid);
  });

  it.each([
    ["daily", { type: "schedule", frequency: "daily", time: "09:00" }],
    ["weekly", { type: "schedule", frequency: "weekly", time: "23:59", weekdays: [1, 4] }],
  ])("accepts a %s schedule trigger", (_label, trigger) => {
    expect(issues({ trigger, conditions: [], actions: [{ type: "create_draft_post", content: "Weekly recap" }] })).toEqual([]);
  });

  it.each([
    ["a weekly schedule without days", { type: "schedule", frequency: "weekly", time: "09:00" }],
    ["a daily schedule with days", { type: "schedule", frequency: "daily", time: "09:00", weekdays: [1] }],
    ["a time that does not exist", { type: "schedule", frequency: "daily", time: "24:00" }],
    ["a repeated day", { type: "schedule", frequency: "weekly", time: "09:00", weekdays: [1, 1] }],
    ["an unknown trigger", { type: "follower_gained" }],
  ])("rejects %s", (_label, trigger) => {
    expect(issues({ trigger, conditions: [], actions: [{ type: "create_draft_post", content: "x" }] })).not.toEqual([]);
  });

  it.each([
    ["on the definition", { ...valid, script: "rm -rf" }],
    ["on the trigger", { ...valid, trigger: { type: "comment_received", webhook: "https://example.test" } }],
    ["on a condition", { ...valid, conditions: [{ type: "sentiment", sentiments: ["negative"], extra: true }] }],
    ["on an action", { ...valid, actions: [{ type: "archive", url: "https://example.test" }] }],
  ])("rejects an unknown key %s", (_label, input) => {
    expect(issues(input)).not.toEqual([]);
  });

  it("rejects an unknown action type, so the engine can never be told to call something else", () => {
    expect(issues({ ...valid, actions: [{ type: "http_request", url: "https://example.test" }] })).not.toEqual([]);
  });

  it("needs at least one action", () => {
    expect(issues({ ...valid, actions: [] })).toEqual(["actions: Add at least one action."]);
  });

  it("caps the number of steps", () => {
    const action = { type: "archive" } as const;
    expect(issues({ ...valid, actions: Array.from({ length: DEFINITION_LIMITS.maxActions + 1 }, () => action) })).not.toEqual([]);
    expect(
      issues({ ...valid, conditions: Array.from({ length: DEFINITION_LIMITS.maxConditions + 1 }, () => ({ type: "author_is_new", value: true })) }),
    ).not.toEqual([]);
  });

  it.each([
    ["a reply text", { type: "send_template_reply", text: "x".repeat(DEFINITION_LIMITS.replyTextChars + 1) }],
    ["an empty reply text", { type: "send_reply", text: "   " }],
    ["a notification title", { type: "create_notification", recipients: "admins", title: "x".repeat(DEFINITION_LIMITS.notificationTitleChars + 1) }],
    ["a notification body", { type: "create_notification", recipients: "admins", title: "ok", body: "x".repeat(DEFINITION_LIMITS.notificationBodyChars + 1) }],
    ["brand notes", { type: "draft_ai_reply", brandNotes: "x".repeat(DEFINITION_LIMITS.brandNotesChars + 1) }],
    ["a draft post", { type: "create_draft_post", content: "x".repeat(DEFINITION_LIMITS.postContentChars + 1) }],
  ])("caps the length of %s", (_label, action) => {
    expect(issues({ ...valid, actions: [action] })).not.toEqual([]);
  });

  it("caps keywords in number and length", () => {
    const tooMany = Array.from({ length: DEFINITION_LIMITS.maxKeywords + 1 }, (_, index) => `word${index}`);
    expect(issues({ ...valid, conditions: [{ type: "keyword", keywords: tooMany }] })).not.toEqual([]);
    expect(issues({ ...valid, conditions: [{ type: "keyword", keywords: ["x".repeat(DEFINITION_LIMITS.keywordChars + 1)] }] })).not.toEqual([]);
    expect(issues({ ...valid, conditions: [{ type: "keyword", keywords: [] }] })).not.toEqual([]);
  });

  it("rejects ids that are not UUIDs", () => {
    expect(issues({ ...valid, actions: [{ type: "assign_to_member", userId: "me" }] })).not.toEqual([]);
    expect(issues({ ...valid, conditions: [{ type: "account", accountIds: ["1,workspace_id.neq.x"] }] })).not.toEqual([]);
  });

  it("rejects a condition the trigger has no facts for", () => {
    expect(
      issues({ trigger: { type: "message_received" }, conditions: [{ type: "sentiment", sentiments: ["negative"] }], actions: [{ type: "archive" }] }),
    ).toHaveLength(1);
    expect(
      issues({ trigger: { type: "schedule", frequency: "daily", time: "09:00" }, conditions: [{ type: "platform", platforms: ["facebook"] }], actions: [{ type: "create_draft_post", content: "x" }] }),
    ).toHaveLength(1);
  });

  it("rejects the same condition twice", () => {
    expect(issues({ ...valid, conditions: [{ type: "author_is_new", value: true }, { type: "author_is_new", value: false }] })).toHaveLength(1);
  });

  it.each([
    ["a reply on a schedule", { type: "schedule", frequency: "daily", time: "09:00" }, { type: "send_template_reply", text: "Hi" }],
    ["a comment reply on a message", { type: "message_received" }, { type: "send_reply", text: "Hi" }],
    ["a direct message on a comment", { type: "comment_received" }, { type: "send_message", text: "Hi" }],
    ["an assignment on a published post", { type: "post_published" }, { type: "assign_to_member", userId: USER }],
  ])("rejects %s", (_label, trigger, action) => {
    expect(issues({ trigger, conditions: [], actions: [action] })).toHaveLength(1);
  });
});

describe("outbound action types", () => {
  it("are exactly the names the database constraint looks for", () => {
    // private.actions_send_externally in supabase/migrations/20261129101400_automations.sql
    expect([...OUTBOUND_ACTION_TYPES].sort()).toEqual(["send_message", "send_reply", "send_template_reply"]);
    for (const type of OUTBOUND_ACTION_TYPES) expect(ACTION_TYPES).toContain(type);
  });

  it("does not count an AI draft or an internal step as outbound", () => {
    expect(isOutboundAction("draft_ai_reply")).toBe(false);
    expect(isOutboundAction("create_notification")).toBe(false);
    expect(definitionSendsExternally(workflowDefinitionSchema.parse(valid))).toBe(false);
    expect(
      definitionSendsExternally(workflowDefinitionSchema.parse({ ...valid, actions: [{ type: "send_template_reply", text: "Thanks!" }] })),
    ).toBe(true);
  });
});

describe("columns", () => {
  it("round-trips through the four database columns", () => {
    const definition = workflowDefinitionSchema.parse({
      trigger: { type: "schedule", frequency: "weekly", time: "09:30", weekdays: [1, 3] },
      conditions: [],
      actions: [{ type: "create_draft_post", content: "Recap", accountIds: [ACCOUNT] }],
    });
    const columns = definitionToColumns(definition);
    expect(columns.trigger_type).toBe("schedule");
    expect(columns.trigger_config).toEqual({ frequency: "weekly", time: "09:30", weekdays: [1, 3] });

    const back = definitionFromColumns(columns);
    expect(back).toEqual({ ok: true, definition });
  });

  it("reports a stored row that does not validate instead of running it", () => {
    const result = definitionFromColumns({ trigger_type: "comment_received", trigger_config: {}, conditions: [], actions: [{ type: "run_sql" }] });
    expect(result.ok).toBe(false);
  });

  it("ignores a trigger type smuggled into trigger_config", () => {
    const result = definitionFromColumns({
      trigger_type: "comment_received",
      trigger_config: { type: "schedule" },
      conditions: [],
      actions: [{ type: "archive" }],
    });
    expect(result.ok && result.definition.trigger.type).toBe("comment_received");
  });
});
