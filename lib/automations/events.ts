import "server-only";

import { z } from "zod";

import { logger } from "@/lib/logger";
import { createAdminClient, type AdminSupabaseClient } from "@/lib/supabase/admin";

import {
  AUTOMATION_EVENT_ORIGINS,
  type AutomationEvent,
  type AutomationEventOrigin,
  type AutomationEventType,
  type EnqueueResult,
  type StoredAutomationEvent,
} from "./types";

/**
 * Event hooks of the automation engine (docs/PROJECT_ARCHITECTURE.md section 10).
 *
 * `enqueueAutomationEvent` is called by the code that stores an event (engagement ingest, the
 * publisher). It inserts one `automation_runs` row per ACTIVE workflow with that trigger; the
 * worker (`features/automations/worker.ts`) evaluates the conditions and runs the actions.
 *
 * - Same event twice = one run: the dedupe key is unique per workflow (`workflow_id, dedupe_key`).
 * - Loop protection: an event caused by the workspace's own outbound activity or by an
 *   automation never creates a run.
 * - Never throws: a failure here must not break the ingest or the publisher. It is logged.
 *
 * Uses the admin client; `workspaceId` must come from a trusted row.
 */

const EVENT_TYPES = ["comment_received", "message_received", "post_published", "post_failed"] as const satisfies readonly AutomationEventType[];

/** Which origin may start a run, per event type. Everything else is ignored. */
const TRIGGERING_ORIGIN: Readonly<Record<AutomationEventType, AutomationEventOrigin>> = {
  comment_received: "contact",
  message_received: "contact",
  post_published: "publisher",
  post_failed: "publisher",
};

const eventSchema = z.object({
  type: z.enum(EVENT_TYPES),
  workspaceId: z.uuid(),
  socialAccountId: z.uuid().nullish(),
  entityId: z.uuid(),
  occurredAt: z.union([z.date(), z.string()]).transform((value, ctx) => {
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) {
      ctx.addIssue({ code: "custom", message: "Invalid time" });
      return z.NEVER;
    }
    return date.toISOString();
  }),
  origin: z.enum(AUTOMATION_EVENT_ORIGINS),
  payload: z.record(z.string().max(60), z.union([z.string().max(300), z.number(), z.boolean(), z.null()])).optional(),
});

/** `comment_received:<comments.id>`. The same for every delivery of the same event. */
export function automationDedupeKey(event: Pick<AutomationEvent, "type" | "entityId">): string {
  return `${event.type}:${event.entityId}`;
}

/** True when an event with this origin may start runs. */
export function originTriggersWorkflows(type: AutomationEventType, origin: AutomationEventOrigin): boolean {
  return TRIGGERING_ORIGIN[type] === origin;
}

export type EnqueueDeps = { admin?: AdminSupabaseClient };

/**
 * @example
 * await enqueueAutomationEvent({
 *   type: "comment_received", workspaceId: account.workspaceId, socialAccountId: account.id,
 *   entityId: stored.id, occurredAt: comment.platformCreatedAt, origin: comment.isOwn ? "own" : "contact",
 * });
 */
export async function enqueueAutomationEvent(event: AutomationEvent, deps: EnqueueDeps = {}): Promise<EnqueueResult> {
  try {
    const parsed = eventSchema.safeParse(event);
    if (!parsed.success) {
      logger.warn("Automation event ignored: invalid shape", {
        fields: parsed.error.issues.map((issue) => issue.path.join(".")).slice(0, 8),
      });
      return { enqueued: 0, matched: 0, ignored: "invalid_event" };
    }
    const data = parsed.data;

    // Loop protection, before anything is read.
    if (!originTriggersWorkflows(data.type, data.origin)) {
      return { enqueued: 0, matched: 0, ignored: "own_activity" };
    }

    const admin = deps.admin ?? createAdminClient();
    const { data: workflows, error } = await admin
      .from("automation_workflows")
      .select("id")
      .eq("workspace_id", data.workspaceId)
      .eq("status", "active")
      .eq("trigger_type", data.type);
    if (error) {
      logger.error("Automation event could not be matched to workflows", { code: error.code, type: data.type });
      return { enqueued: 0, matched: 0, ignored: "error" };
    }
    if (!workflows || workflows.length === 0) return { enqueued: 0, matched: 0, ignored: null };

    const stored: StoredAutomationEvent = {
      type: data.type,
      workspaceId: data.workspaceId,
      socialAccountId: data.socialAccountId ?? null,
      entityId: data.entityId,
      occurredAt: data.occurredAt,
      origin: data.origin,
      payload: data.payload ?? {},
    };
    const dedupeKey = automationDedupeKey(data);

    const { data: inserted, error: insertError } = await admin
      .from("automation_runs")
      .upsert(
        workflows.map((workflow) => ({
          workspace_id: data.workspaceId,
          workflow_id: workflow.id,
          dedupe_key: dedupeKey,
          trigger_event: stored,
        })),
        // A second delivery of the same event changes nothing.
        { onConflict: "workflow_id,dedupe_key", ignoreDuplicates: true },
      )
      .select("id");
    if (insertError) {
      logger.error("Automation runs could not be enqueued", { code: insertError.code, type: data.type });
      return { enqueued: 0, matched: workflows.length, ignored: "error" };
    }

    return { enqueued: inserted?.length ?? 0, matched: workflows.length, ignored: null };
  } catch (error) {
    logger.error("Automation event could not be enqueued", { error });
    return { enqueued: 0, matched: 0, ignored: "error" };
  }
}
