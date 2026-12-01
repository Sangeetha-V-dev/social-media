import { z } from "zod";

import { uuidSchema, workspaceSlugSchema } from "@/lib/validations/common";

export const markNotificationReadSchema = z.object({
  workspaceSlug: workspaceSlugSchema,
  notificationId: uuidSchema,
});

export const markAllNotificationsReadSchema = z.object({
  workspaceSlug: workspaceSlugSchema,
});

/** Payload of the `notification.created` broadcast (ids and status only). */
export const notificationCreatedPayloadSchema = z.object({
  id: uuidSchema,
  workspace_id: uuidSchema,
});

export type MarkNotificationReadDto = z.input<typeof markNotificationReadSchema>;
export type MarkAllNotificationsReadDto = z.input<typeof markAllNotificationsReadSchema>;
