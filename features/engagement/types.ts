import { z } from "zod";

/**
 * Realtime contract of the engagement channel (docs/API_DOCUMENTATION.md, Realtime).
 * Client-safe. The broadcasts carry ids only; they are a signal to re-read, never content.
 */

/** Private channel, authorised for workspace members by RLS on `realtime.messages`. */
export function inboxChannelName(workspaceId: string): string {
  return `workspace:${workspaceId}:inbox`;
}

export const INBOX_EVENTS = ["comment.created", "message.created", "conversation.updated"] as const;
export type InboxEvent = (typeof INBOX_EVENTS)[number];

/** Every broadcast on the channel has at least the id of the row that changed. */
export const inboxBroadcastSchema = z.object({ id: z.uuid() }).loose();

/** Who can be given a comment or a conversation. */
export type AssigneeDto = {
  userId: string;
  /** Full name, or a neutral label when the profile has none. */
  name: string;
};

/** What the signed-in member may do. Hides controls only; every Server Action checks again. */
export type EngagementPermissionsDto = {
  canReply: boolean;
  canHide: boolean;
  canAssign: boolean;
};
