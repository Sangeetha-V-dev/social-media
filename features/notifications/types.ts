export const NOTIFICATION_SEVERITIES = ["info", "success", "warning", "error"] as const;

export type NotificationSeverity = (typeof NOTIFICATION_SEVERITIES)[number];

/** One in-app notification of the signed-in user. Text fields are untrusted plain text. */
export type NotificationDto = {
  id: string;
  /** Machine name of the event, for example `post.failed`. */
  type: string;
  severity: NotificationSeverity;
  title: string;
  body: string | null;
  /** Internal path to open (one leading `/`), or null. */
  actionUrl: string | null;
  /** ISO timestamp, or null while unread. */
  readAt: string | null;
  /** ISO timestamp. */
  createdAt: string;
};

/** Private Realtime channel that carries the user's `notification.created` events. */
export function notificationsChannelName(userId: string): string {
  return `user:${userId}:notifications`;
}

export const NOTIFICATION_CREATED_EVENT = "notification.created";

/** How many notifications the bell shows. */
export const BELL_NOTIFICATION_LIMIT = 10;
