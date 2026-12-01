import { z } from "zod";

import { PLATFORM_IDS } from "@/config/platforms";

import { DEFINITION_LIMITS } from "./constants";
import { AUTOMATION_TRIGGER_TYPES, SENTIMENTS, type AutomationTriggerType } from "./types";

/**
 * The stored shape of a workflow: one trigger, a list of conditions (all must match) and a
 * list of actions (run in order). docs/PROJECT_ARCHITECTURE.md section 10.
 *
 * The database keeps the three parts in `automation_workflows.trigger_type`,
 * `trigger_config`, `conditions` and `actions`; `definitionToColumns` / `definitionFromColumns`
 * convert. Everything is strict: an unknown key or an unknown step type is rejected, so the
 * worker never has to guess what a stored step means.
 *
 * Client-safe (no server-only import): the builder validates with the same schema.
 */

const L = DEFINITION_LIMITS;

const timeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a 24-hour time such as 09:30.");

/** Trimmed text of 1 to `max` characters. */
const text = (max: number, label: string) =>
  z
    .string()
    .trim()
    .min(1, `${label} cannot be empty.`)
    .max(max, `${label} can be at most ${max} characters.`);

// ---------------------------------------------------------------------------
// Trigger
// ---------------------------------------------------------------------------

/** 0 = Sunday … 6 = Saturday, in the workspace timezone. */
export const WEEKDAYS = [0, 1, 2, 3, 4, 5, 6] as const;

const scheduleTriggerSchema = z
  .strictObject({
    type: z.literal("schedule"),
    frequency: z.enum(["daily", "weekly"]),
    /** Local time in the workspace timezone. */
    time: timeSchema,
    weekdays: z
      .array(z.int().min(0).max(6))
      .min(1, "Choose at least one day.")
      .max(7)
      .refine((days) => new Set(days).size === days.length, "A day can be chosen once.")
      .optional(),
  })
  .superRefine((value, ctx) => {
    if (value.frequency === "weekly" && !value.weekdays) {
      ctx.addIssue({ code: "custom", path: ["weekdays"], message: "Choose at least one day." });
    }
    if (value.frequency === "daily" && value.weekdays) {
      ctx.addIssue({ code: "custom", path: ["weekdays"], message: "A daily schedule has no days." });
    }
  });

export const triggerSchema = z.union([
  z.strictObject({ type: z.literal("comment_received") }),
  z.strictObject({ type: z.literal("message_received") }),
  z.strictObject({ type: z.literal("post_published") }),
  z.strictObject({ type: z.literal("post_failed") }),
  scheduleTriggerSchema,
]);
export type AutomationTrigger = z.infer<typeof triggerSchema>;

// ---------------------------------------------------------------------------
// Conditions
// ---------------------------------------------------------------------------

export const CONDITION_TYPES = [
  "platform",
  "account",
  "keyword",
  "sentiment",
  "author_is_new",
  "time_of_day",
] as const;
export type ConditionType = (typeof CONDITION_TYPES)[number];

export const conditionSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("platform"),
    platforms: z.array(z.enum(PLATFORM_IDS)).min(1, "Choose at least one platform.").max(PLATFORM_IDS.length),
  }),
  z.strictObject({
    type: z.literal("account"),
    accountIds: z.array(z.uuid()).min(1, "Choose at least one account.").max(L.maxAccounts),
  }),
  z.strictObject({
    type: z.literal("keyword"),
    /** Matches when the text contains any of the keywords, ignoring case. */
    keywords: z
      .array(text(L.keywordChars, "A keyword"))
      .min(1, "Add at least one keyword.")
      .max(L.maxKeywords, `Use at most ${L.maxKeywords} keywords.`),
  }),
  z.strictObject({
    type: z.literal("sentiment"),
    sentiments: z.array(z.enum(SENTIMENTS)).min(1, "Choose at least one sentiment.").max(SENTIMENTS.length),
  }),
  z.strictObject({ type: z.literal("author_is_new"), value: z.boolean() }),
  z.strictObject({
    type: z.literal("time_of_day"),
    /** Local times in the workspace timezone. `from` later than `to` spans midnight. */
    from: timeSchema,
    to: timeSchema,
  }),
]);
export type AutomationCondition = z.infer<typeof conditionSchema>;

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

/**
 * Action types that send something to another person on a platform. The names are fixed by
 * the database: `private.actions_send_externally` (migration 14) looks for exactly these.
 */
export const OUTBOUND_ACTION_TYPES = ["send_reply", "send_message", "send_template_reply"] as const;
export type OutboundActionType = (typeof OUTBOUND_ACTION_TYPES)[number];

export const ACTION_TYPES = [
  "create_notification",
  "assign_to_member",
  "archive",
  "draft_ai_reply",
  ...OUTBOUND_ACTION_TYPES,
  "create_draft_post",
] as const;
export type ActionType = (typeof ACTION_TYPES)[number];

/** Same values as `AI_TONES` in lib/ai/schemas.ts (server-only, so not imported here). */
export const REPLY_TONES = ["friendly", "professional", "playful", "bold", "informative", "inspirational"] as const;

const outboundText = text(L.replyTextChars, "The reply text");

export const actionSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("create_notification"),
    recipients: z.enum(["admins", "all_members"]),
    title: text(L.notificationTitleChars, "The title"),
    body: z.string().trim().max(L.notificationBodyChars, `The text can be at most ${L.notificationBodyChars} characters.`).optional(),
  }),
  z.strictObject({ type: z.literal("assign_to_member"), userId: z.uuid("Choose a member.") }),
  z.strictObject({ type: z.literal("archive") }),
  z.strictObject({
    type: z.literal("draft_ai_reply"),
    tone: z.enum(REPLY_TONES).optional(),
    brandNotes: z.string().trim().max(L.brandNotesChars, `The notes can be at most ${L.brandNotesChars} characters.`).optional(),
  }),
  z.strictObject({ type: z.literal("send_reply"), text: outboundText }),
  z.strictObject({ type: z.literal("send_message"), text: outboundText }),
  z.strictObject({ type: z.literal("send_template_reply"), text: outboundText }),
  z.strictObject({
    type: z.literal("create_draft_post"),
    title: z.string().trim().max(L.postTitleChars, `The title can be at most ${L.postTitleChars} characters.`).optional(),
    content: text(L.postContentChars, "The post text"),
    accountIds: z.array(z.uuid()).max(L.maxAccounts).default([]),
  }),
]);
export type AutomationAction = z.infer<typeof actionSchema>;

export function isOutboundAction(type: string): type is OutboundActionType {
  return (OUTBOUND_ACTION_TYPES as readonly string[]).includes(type);
}

// ---------------------------------------------------------------------------
// What fits which trigger
// ---------------------------------------------------------------------------

const ENGAGEMENT_ACTIONS: readonly ActionType[] = ["create_notification", "assign_to_member", "archive", "draft_ai_reply", "send_template_reply", "create_draft_post"];
const POST_ACTIONS: readonly ActionType[] = ["create_notification", "create_draft_post"];

/** Actions that make sense for a trigger: a schedule has no comment to answer. */
export const ACTIONS_BY_TRIGGER: Readonly<Record<AutomationTriggerType, readonly ActionType[]>> = {
  comment_received: [...ENGAGEMENT_ACTIONS, "send_reply"],
  message_received: [...ENGAGEMENT_ACTIONS, "send_message"],
  post_published: POST_ACTIONS,
  post_failed: POST_ACTIONS,
  schedule: POST_ACTIONS,
};

/** Conditions a trigger has the facts for. Message sentiment is not stored, so it is not offered. */
export const CONDITIONS_BY_TRIGGER: Readonly<Record<AutomationTriggerType, readonly ConditionType[]>> = {
  comment_received: ["platform", "account", "keyword", "sentiment", "author_is_new", "time_of_day"],
  message_received: ["platform", "account", "keyword", "author_is_new", "time_of_day"],
  post_published: ["platform", "account", "time_of_day"],
  post_failed: ["platform", "account", "time_of_day"],
  schedule: [],
};

export const TRIGGER_LABELS: Readonly<Record<AutomationTriggerType, string>> = {
  comment_received: "A comment is received",
  message_received: "A direct message is received",
  post_published: "A post is published",
  post_failed: "A post fails to publish",
  schedule: "On a schedule",
};

export const CONDITION_LABELS: Readonly<Record<ConditionType, string>> = {
  platform: "Platform is",
  account: "Account is",
  keyword: "Text contains a keyword",
  sentiment: "Sentiment is",
  author_is_new: "Author is new",
  time_of_day: "Time of day is between",
};

export const ACTION_LABELS: Readonly<Record<ActionType, string>> = {
  create_notification: "Notify people",
  assign_to_member: "Assign to a member",
  archive: "Archive it",
  draft_ai_reply: "Draft an AI reply for approval",
  send_reply: "Reply to the comment with fixed text",
  send_message: "Answer the message with fixed text",
  send_template_reply: "Send a template reply",
  create_draft_post: "Create a draft post",
};

// ---------------------------------------------------------------------------
// Definition
// ---------------------------------------------------------------------------

export const workflowDefinitionSchema = z
  .strictObject({
    trigger: triggerSchema,
    conditions: z.array(conditionSchema).max(L.maxConditions, `Use at most ${L.maxConditions} conditions.`),
    actions: z
      .array(actionSchema)
      .min(1, "Add at least one action.")
      .max(L.maxActions, `Use at most ${L.maxActions} actions.`),
  })
  .superRefine((definition, ctx) => {
    const trigger = definition.trigger.type;
    const allowedConditions = CONDITIONS_BY_TRIGGER[trigger];
    const seen = new Set<string>();
    definition.conditions.forEach((condition, index) => {
      if (!allowedConditions.includes(condition.type)) {
        ctx.addIssue({
          code: "custom",
          path: ["conditions", index, "type"],
          message: `"${CONDITION_LABELS[condition.type]}" cannot be used with the trigger "${TRIGGER_LABELS[trigger]}".`,
        });
      }
      if (seen.has(condition.type)) {
        ctx.addIssue({
          code: "custom",
          path: ["conditions", index, "type"],
          message: `"${CONDITION_LABELS[condition.type]}" is already in the list. Change that condition instead of adding a second one.`,
        });
      }
      seen.add(condition.type);
    });

    const allowedActions = ACTIONS_BY_TRIGGER[trigger];
    definition.actions.forEach((action, index) => {
      if (!allowedActions.includes(action.type)) {
        ctx.addIssue({
          code: "custom",
          path: ["actions", index, "type"],
          message: `"${ACTION_LABELS[action.type]}" cannot be used with the trigger "${TRIGGER_LABELS[trigger]}".`,
        });
      }
    });
  });

export type WorkflowDefinition = z.infer<typeof workflowDefinitionSchema>;
export type WorkflowDefinitionInput = z.input<typeof workflowDefinitionSchema>;

/** True when the workflow would send a public reply or a direct message. */
export function definitionSendsExternally(definition: Pick<WorkflowDefinition, "actions">): boolean {
  return definition.actions.some((action) => isOutboundAction(action.type));
}

export type WorkflowColumns = {
  trigger_type: AutomationTriggerType;
  trigger_config: Record<string, string | number | number[]>;
  conditions: AutomationCondition[];
  actions: AutomationAction[];
};

/** The definition as the four columns of `automation_workflows`. */
export function definitionToColumns(definition: WorkflowDefinition): WorkflowColumns {
  const { type, ...config } = definition.trigger;
  return { trigger_type: type, trigger_config: config, conditions: definition.conditions, actions: definition.actions };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isTriggerType(value: unknown): value is AutomationTriggerType {
  return typeof value === "string" && (AUTOMATION_TRIGGER_TYPES as readonly string[]).includes(value);
}

/**
 * Reads the stored columns back into a definition. Stored JSON is validated like any other
 * input: a row that does not parse is reported, never run.
 */
export function definitionFromColumns(row: {
  trigger_type: string;
  trigger_config: unknown;
  conditions: unknown;
  actions: unknown;
}): { ok: true; definition: WorkflowDefinition } | { ok: false; error: z.ZodError } {
  const parsed = workflowDefinitionSchema.safeParse({
    trigger: { ...(isRecord(row.trigger_config) ? row.trigger_config : {}), type: row.trigger_type },
    conditions: row.conditions,
    actions: row.actions,
  });
  return parsed.success ? { ok: true, definition: parsed.data } : { ok: false, error: parsed.error };
}
