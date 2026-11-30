import "server-only";

import { PLATFORMS, type PlatformId } from "@/config/platforms";
import { getPlatformCapabilities } from "@/lib/social/capabilities";

/**
 * What one connected account can do with comments and messages, with a plain-language
 * reason for everything it cannot do. The UI disables a control and shows the reason;
 * the Server Actions refuse with the same reason.
 *
 * The answer is the platform's static capabilities narrowed by `social_accounts.capabilities`.
 * The stored value is read leniently because two shapes exist: the adapter shape
 * (`{ comments: { reply: true, … }, messaging: { send: true, … } }`) and a flat one
 * (`{ comments: false }`). A stored value can only switch a capability off, never on.
 */

export type EngagementCapability = { allowed: boolean; reason: string | null };

export type EngagementCapabilities = {
  comments: {
    read: EngagementCapability;
    reply: EngagementCapability;
    hide: EngagementCapability;
    delete: EngagementCapability;
  };
  messaging: {
    read: EngagementCapability;
    send: EngagementCapability;
    replyWindowHours: number | null;
  };
};

type CommentAction = "read" | "reply" | "hide" | "delete";
type MessagingAction = "read" | "send";

const YES: EngagementCapability = { allowed: true, reason: null };

const no = (reason: string): EngagementCapability => ({ allowed: false, reason });

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** False only when the stored capabilities say so explicitly. */
function storedAllows(stored: unknown, group: "comments" | "messaging", action: string): boolean {
  if (!isRecord(stored)) return true;
  const value = stored[group];
  if (value === false) return false;
  if (isRecord(value) && value[action] === false) return false;
  return true;
}

const COMMENT_VERBS: Readonly<Record<CommentAction, string>> = {
  read: "reading comments",
  reply: "replying to comments",
  hide: "hiding comments",
  delete: "deleting comments",
};

/** Why the platform's official API does not offer the action. */
function platformReason(platform: PlatformId, group: "comments" | "messaging", action: string): string {
  const name = PLATFORMS[platform].displayName;
  if (group === "messaging") {
    if (platform === "youtube") return "YouTube has no messaging API, so there are no direct messages to show or send.";
    if (platform === "linkedin") {
      return "LinkedIn does not open its messaging API to this app, so direct messages are not available.";
    }
    return `${name} direct messages are not available in this app.`;
  }
  if (platform === "linkedin" && action === "hide") {
    return "LinkedIn has no way to hide a comment through its API. You can delete the comment instead.";
  }
  return `${name} does not support ${COMMENT_VERBS[action as CommentAction] ?? "this"} through its API.`;
}

function accountReason(platform: PlatformId, group: "comments" | "messaging"): string {
  const name = PLATFORMS[platform].displayName;
  return group === "comments"
    ? `This ${name} account was connected without the permission to manage comments. Reconnect it and accept the comment permissions.`
    : `This ${name} account was connected without the permission to manage messages. Reconnect it and accept the messaging permissions.`;
}

export function resolveEngagementCapabilities(platform: PlatformId, stored: unknown): EngagementCapabilities {
  const base = getPlatformCapabilities(platform);

  const comment = (action: CommentAction): EngagementCapability => {
    if (!base.comments[action]) return no(platformReason(platform, "comments", action));
    if (!storedAllows(stored, "comments", action)) return no(accountReason(platform, "comments"));
    return YES;
  };
  const messaging = (action: MessagingAction): EngagementCapability => {
    if (!base.messaging[action]) return no(platformReason(platform, "messaging", action));
    if (!storedAllows(stored, "messaging", action)) return no(accountReason(platform, "messaging"));
    return YES;
  };

  return {
    comments: { read: comment("read"), reply: comment("reply"), hide: comment("hide"), delete: comment("delete") },
    messaging: {
      read: messaging("read"),
      send: messaging("send"),
      replyWindowHours: base.messaging.replyWindowHours,
    },
  };
}
