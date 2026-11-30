import { z } from "zod";

import { PLATFORM_IDS } from "@/config/platforms";
import { AUTOMATION_LIMITS, DEFINITION_LIMITS } from "@/lib/automations/constants";
import { workflowDefinitionSchema } from "@/lib/automations/definition";
import { SENTIMENTS } from "@/lib/automations/types";
import { uuidSchema, workspaceSlugSchema } from "@/lib/validations/common";

/** Inputs of the automation Server Actions (docs/API_DOCUMENTATION.md 4.9). */

const nameSchema = z
  .string()
  .trim()
  .min(1, "Give the workflow a name.")
  .max(DEFINITION_LIMITS.nameChars, `The name can be at most ${DEFINITION_LIMITS.nameChars} characters.`);

const descriptionSchema = z
  .string()
  .trim()
  .max(DEFINITION_LIMITS.descriptionChars, `The description can be at most ${DEFINITION_LIMITS.descriptionChars} characters.`);

export const createWorkflowSchema = z.strictObject({
  workspaceSlug: workspaceSlugSchema,
  name: nameSchema,
  description: descriptionSchema.optional(),
  definition: workflowDefinitionSchema,
});
export type CreateWorkflowInput = z.input<typeof createWorkflowSchema>;

export const updateWorkflowSchema = z
  .strictObject({
    workspaceSlug: workspaceSlugSchema,
    workflowId: uuidSchema,
    name: nameSchema.optional(),
    description: descriptionSchema.optional(),
    definition: workflowDefinitionSchema.optional(),
  })
  .refine((value) => value.name !== undefined || value.description !== undefined || value.definition !== undefined, {
    message: "Nothing to change.",
  });
export type UpdateWorkflowInput = z.input<typeof updateWorkflowSchema>;

export const workflowRefSchema = z.strictObject({ workspaceSlug: workspaceSlugSchema, workflowId: uuidSchema });
export type WorkflowRefInput = z.input<typeof workflowRefSchema>;

export const enableAutoSendSchema = z.strictObject({
  workspaceSlug: workspaceSlugSchema,
  workflowId: uuidSchema,
  dailyCap: z
    .int("Enter a whole number.")
    .min(1, "The daily limit must be at least 1.")
    .max(AUTOMATION_LIMITS.maxAutoSendDailyCap, `The daily limit can be at most ${AUTOMATION_LIMITS.maxAutoSendDailyCap}.`),
  /** The person has read the risk statement in the dialog. */
  acknowledgeRisk: z.literal(true, "Confirm that you understand the risk."),
});
export type EnableAutoSendInput = z.input<typeof enableAutoSendSchema>;

const timeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a 24-hour time such as 09:30.");

/** A made-up event for the test run. Every field is optional: what is left out counts as "not known". */
export const sampleEventSchema = z.strictObject({
  kind: z.literal("sample"),
  text: z.string().max(2000, "The sample text can be at most 2000 characters.").optional(),
  sentiment: z.enum(SENTIMENTS).optional(),
  platform: z.enum(PLATFORM_IDS).optional(),
  accountId: uuidSchema.optional(),
  authorIsNew: z.boolean().optional(),
  time: timeSchema.optional(),
});

/** A real recent comment or message of the workspace. */
export const recentEventSchema = z.strictObject({ kind: z.literal("recent"), entityId: uuidSchema });

export const testWorkflowSchema = z.strictObject({
  workspaceSlug: workspaceSlugSchema,
  workflowId: uuidSchema,
  event: z.discriminatedUnion("kind", [sampleEventSchema, recentEventSchema]),
});
export type TestWorkflowInput = z.input<typeof testWorkflowSchema>;
export type TestEvent = z.output<typeof testWorkflowSchema>["event"];

export const listRunsSchema = z.strictObject({
  workspaceSlug: workspaceSlugSchema,
  workflowId: uuidSchema,
  cursor: z.string().max(400).nullish(),
});
export type ListRunsInput = z.input<typeof listRunsSchema>;

/** Zod issues keyed by their path (`definition.actions.0.text`), for per-step messages in the builder. */
export function pathFieldErrors(error: z.ZodError): Record<string, string[]> {
  const fieldErrors: Record<string, string[]> = {};
  for (const issue of error.issues) {
    const key = issue.path.map(String).join(".") || "form";
    (fieldErrors[key] ??= []).push(issue.message);
  }
  return fieldErrors;
}
