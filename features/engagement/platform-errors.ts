import "server-only";

import { PLATFORMS, type PlatformId } from "@/config/platforms";
import { isSocialApiError } from "@/lib/social/errors";
import type { ActionErrorCode } from "@/lib/utils/result";

/**
 * Turns a failed platform call into a message a person can act on. The platform's own text
 * is never shown (it can be technical or contain ids); it stays in the server log.
 */

export type EngagementOperation = "reply" | "hide" | "delete" | "message";

export type PlatformFailure = {
  code: ActionErrorCode;
  message: string;
  retryAfterSeconds?: number;
};

const WHAT: Readonly<Record<EngagementOperation, { noun: string; done: string }>> = {
  reply: { noun: "reply", done: "posted" },
  hide: { noun: "change", done: "applied" },
  delete: { noun: "deletion", done: "applied" },
  message: { noun: "message", done: "sent" },
};

export function describePlatformError(
  error: unknown,
  platform: PlatformId,
  operation: EngagementOperation,
): PlatformFailure {
  const name = PLATFORMS[platform].displayName;
  const { noun, done } = WHAT[operation];

  if (!isSocialApiError(error)) {
    return {
      code: "PLATFORM_ERROR",
      message: `The ${noun} could not be ${done} on ${name}. Try again in a moment.`,
    };
  }

  // A request that creates something public got no answer: it may exist.
  if (error.outcomeUnknown) {
    return {
      code: "PLATFORM_ERROR",
      message: `${name} did not confirm the ${noun}, so it may or may not have been ${done}. Check on ${name} before you try again.`,
    };
  }

  if (error.code === "outside_reply_window") {
    return {
      code: "CONFLICT",
      message: `The reply window is closed. ${name} allows a reply only within 24 hours of the person's last message.`,
    };
  }
  if (error.code === "not_supported" || error.code === "platform_not_supported") {
    return { code: "NOT_SUPPORTED", message: `${name} does not support this through its API.` };
  }
  if (error.code === "platform_disabled") {
    return { code: "NOT_SUPPORTED", message: `${name} is switched off in this environment.` };
  }
  if (error.code === "message_too_long") {
    return {
      code: "VALIDATION",
      message:
        platform === "instagram"
          ? "Instagram messages can be at most 1,000 bytes. Shorten the message and try again."
          : `The message is too long for ${name}. Shorten it and try again.`,
    };
  }
  if (error.code === "message_empty") {
    return { code: "VALIDATION", message: "Write a message before you send it." };
  }

  switch (error.category) {
    case "auth":
      return {
        code: "PLATFORM_ERROR",
        message: `${name} no longer accepts the saved login of this account. Reconnect the account on the Accounts page, then try again.`,
      };
    case "rate_limit":
      return {
        code: "PLATFORM_ERROR",
        message: `${name} is limiting requests from this account right now. Wait a few minutes and try again.`,
        ...(error.retryAfterSeconds !== null ? { retryAfterSeconds: error.retryAfterSeconds } : {}),
      };
    case "quota":
      return {
        code: "PLATFORM_ERROR",
        message:
          platform === "youtube"
            ? "The daily YouTube API quota is used up. It resets at midnight Pacific Time; try again after that."
            : `The ${name} API quota is used up for now. Try again later.`,
      };
    case "validation":
      return {
        code: "PLATFORM_ERROR",
        message:
          operation === "reply" || operation === "message"
            ? `${name} did not accept this ${noun}. It may be too long, or the original may have been removed. Check it and try again.`
            : `${name} did not accept this ${noun}. The comment may already have been removed.`,
      };
    case "network":
    case "platform":
      return {
        code: "PLATFORM_ERROR",
        message: `${name} did not answer. Nothing was ${done}. Try again in a moment.`,
      };
    default:
      return {
        code: "PLATFORM_ERROR",
        message: `The ${noun} could not be ${done} on ${name}. Try again in a moment.`,
      };
  }
}
