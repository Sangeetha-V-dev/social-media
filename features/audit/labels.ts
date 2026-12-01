/**
 * Plain-language names for audit actions and entities. Pure and client-safe.
 * An action without an entry is shown as its machine name turned into words, so a new
 * action is never hidden; add it here when it is introduced.
 */

const ACTION_LABELS: Readonly<Record<string, string>> = {
  "workspace.created": "Created the workspace",
  "workspace.updated": "Changed the workspace settings",
  "workspace.deleted": "Deleted the workspace",
  "workspace.ownership_transferred": "Transferred ownership of the workspace",
  "workspace.plan_changed": "Changed the plan",
  "member.invited": "Invited a member",
  "member.joined": "Joined the workspace",
  "member.left": "Left the workspace",
  "member.removed": "Removed a member",
  "member.role_changed": "Changed the role of a member",
  "invitation.resent": "Sent an invitation again",
  "invitation.revoked": "Revoked an invitation",
  "social_account.connected": "Connected a social account",
  "social_account.reconnected": "Reconnected a social account",
  "social_account.disconnected": "Disconnected a social account",
  "social_account.renamed": "Renamed a social account",
  "social_account.token_refresh_failed": "A token refresh failed",
  "social_account.needs_reauth": "A social account needs reconnecting",
  "social_account.data_deletion_requested": "A platform asked to delete account data",
  "post.created": "Created a post",
  "post.updated": "Edited a post",
  "post.edited": "Edited a post",
  "post.duplicated": "Duplicated a post",
  "post.approval_requested": "Asked for approval of a post",
  "post.submitted": "Submitted a post for approval",
  "post.approved": "Approved a post",
  "post.rejected": "Rejected a post",
  "post.scheduled": "Scheduled a post",
  "post.rescheduled": "Rescheduled a post",
  "post.cancelled": "Cancelled a scheduled post",
  "post.deleted": "Deleted a post",
  "post.published": "Published a post",
  "post.failed": "A post failed to publish",
  "post.retried": "Retried a failed post",
  "post.marked_published": "Marked a post as published manually",
  "comment.replied": "Replied to a comment",
  "comment.hidden": "Hid a comment",
  "comment.unhidden": "Showed a hidden comment again",
  "comment.deleted": "Deleted a comment",
  "comment.assigned": "Assigned a comment",
  "message.sent": "Sent a message",
  "conversation.assigned": "Assigned a conversation",
  "conversation.updated": "Changed a conversation",
  "media.uploaded": "Uploaded a media file",
  "media.updated": "Changed a media file",
  "media.deleted": "Deleted a media file",
  "automation.auto_send_enabled": "Turned on automatic sending for an automation",
  "automation.auto_send_disabled": "Turned off automatic sending for an automation",
  "auth.password_changed": "Changed their password",
  "analytics.exported": "Exported analytics",
  "export.downloaded": "Downloaded an export",
};

/** Start of an action name → the name of its group in the "Action" filter. */
export const AUDIT_ACTION_GROUPS: ReadonlyArray<{ prefix: string; label: string }> = [
  { prefix: "workspace.", label: "Workspace" },
  { prefix: "member.", label: "Team members" },
  { prefix: "invitation.", label: "Invitations" },
  { prefix: "social_account.", label: "Social accounts" },
  { prefix: "post.", label: "Posts" },
  { prefix: "media.", label: "Media" },
  { prefix: "comment.", label: "Comments" },
  { prefix: "conversation.", label: "Conversations" },
  { prefix: "message.", label: "Messages" },
  { prefix: "ai_reply.", label: "AI replies" },
  { prefix: "automation.", label: "Automations" },
  { prefix: "analytics.", label: "Analytics" },
  { prefix: "export.", label: "Exports" },
  { prefix: "auth.", label: "Sign-in and password" },
  { prefix: "security.", label: "Security" },
];

const ENTITY_LABELS: Readonly<Record<string, string>> = {
  workspace: "Workspace",
  workspace_member: "Team member",
  workspace_invitation: "Invitation",
  social_account: "Social account",
  post: "Post",
  post_variant: "Post target",
  scheduled_post: "Scheduled post",
  media_asset: "Media file",
  comment: "Comment",
  conversation: "Conversation",
  message: "Message",
  ai_reply_suggestion: "AI reply",
  automation_workflow: "Automation",
  profile: "Profile",
};

/** Entity types offered in the "Entity" filter, in this order. */
export const AUDIT_ENTITY_TYPES: readonly string[] = Object.keys(ENTITY_LABELS);

/** `role_changed` → `Role changed`; `ai_reply.sent` → `Ai reply: sent`. */
function humanize(machineName: string): string {
  const words = machineName.replaceAll(".", ": ").replaceAll("_", " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : machineName;
}

/** What happened, in words. Never empty for a non-empty action. */
export function auditActionLabel(action: string): string {
  return ACTION_LABELS[action] ?? humanize(action);
}

export function auditEntityLabel(entityType: string | null): string | null {
  if (!entityType) return null;
  return ENTITY_LABELS[entityType] ?? humanize(entityType);
}

const ACTOR_TYPE_LABELS: Readonly<Record<string, string>> = {
  system: "System",
  automation: "Automation",
  webhook: "Platform webhook",
};

/** Who did it, when there is no member name to show. */
export function auditActorFallback(actorType: string, actorId: string | null): string {
  if (actorType !== "user") return ACTOR_TYPE_LABELS[actorType] ?? humanize(actorType);
  return actorId ? "Former member" : "Deleted account";
}
