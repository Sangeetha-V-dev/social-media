import type { AccountCapabilitiesDto } from "./types";

/**
 * Turns a capability matrix into plain sentences for the connect dialog and the account card.
 * Pure and client-safe. It only repeats what the matrix says: nothing is assumed.
 */

export type CapabilitySummary = {
  supported: string[];
  notSupported: string[];
  limits: string[];
};

const PUBLISH_LABELS: ReadonlyArray<[keyof AccountCapabilitiesDto["publish"], string]> = [
  ["text", "text posts"],
  ["image", "photos"],
  ["video", "videos"],
  ["carousel", "posts with several photos"],
  ["story", "stories"],
  ["link", "link posts"],
  ["poll", "polls"],
];

function joinList(items: readonly string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function summariseCapabilities(capabilities: AccountCapabilitiesDto): CapabilitySummary {
  const supported: string[] = [];
  const notSupported: string[] = [];
  const limits: string[] = [];

  const canPublish = PUBLISH_LABELS.filter(([key]) => capabilities.publish[key]).map(([, label]) => label);
  const cannotPublish = PUBLISH_LABELS.filter(([key]) => !capabilities.publish[key]).map(([, label]) => label);
  if (canPublish.length > 0) supported.push(`Publish ${joinList(canPublish)}`);
  else notSupported.push("Publishing");
  if (canPublish.length > 0 && cannotPublish.length > 0) notSupported.push(capitalise(joinList(cannotPublish)));

  const { comments, messaging, analytics } = capabilities;
  if (comments.read) {
    const actions = [
      comments.reply ? "reply to" : null,
      comments.hide ? "hide" : null,
      comments.delete ? "delete" : null,
    ].filter((item): item is string => item !== null);
    supported.push(actions.length > 0 ? `Read, ${joinList(actions)} comments` : "Read comments");
    if (!comments.hide) notSupported.push("Hiding comments");
  } else {
    notSupported.push("Comments");
  }

  if (messaging.read || messaging.send) {
    supported.push(messaging.send ? "Read and answer direct messages" : "Read direct messages");
    if (messaging.send && messaging.replyWindowHours !== null) {
      limits.push(
        `Messages can be answered only within ${messaging.replyWindowHours} hours of the person's last message.`,
      );
    }
  } else {
    notSupported.push("Direct messages");
  }

  if (analytics.account || analytics.post) {
    const levels = [analytics.account ? "account" : null, analytics.post ? "post" : null].filter(
      (item): item is string => item !== null,
    );
    supported.push(`${capitalise(joinList(levels))} statistics`);
  } else {
    notSupported.push("Statistics");
  }

  if (canPublish.length > 0) {
    if (capabilities.limits.maxTextLength > 0) {
      limits.push(`Up to ${capabilities.limits.maxTextLength.toLocaleString("en-US")} characters of text per post.`);
    }
    if (capabilities.limits.maxMedia > 0) {
      limits.push(
        capabilities.limits.maxMedia === 1
          ? "One media file per post."
          : `Up to ${capabilities.limits.maxMedia} media files per post.`,
      );
    }
    if (capabilities.limits.maxHashtags !== undefined) {
      limits.push(`Up to ${capabilities.limits.maxHashtags} hashtags per post.`);
    }
  }

  return { supported, notSupported, limits };
}
