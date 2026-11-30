import type { PlatformId } from "@/config/platforms";

/**
 * Messaging reply window (Messenger and Instagram: 24 hours after the person's last message).
 * Pure and client-safe: the clock is passed in. The server decides with this same function
 * before anything is sent; the reply box uses it to show the remaining time.
 *
 * The adapters refuse a send when `now - lastInbound >= window`, so the window is open only
 * while the remaining time is greater than zero.
 */

const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;

/** Hours a reply is allowed after the person's last message. Platforms without an entry have no window rule. */
export const REPLY_WINDOW_HOURS: Readonly<Partial<Record<PlatformId, number>>> = {
  facebook: 24,
  instagram: 24,
};

/** The window is shown as "closing soon" at or below this much remaining time. */
export const REPLY_WINDOW_WARNING_MS = HOUR_MS;

export type ReplyWindowStatus =
  /** A reply can be sent. */
  | "open"
  /** A reply can be sent, with one hour or less left. */
  | "closing_soon"
  /** The window has passed. */
  | "closed"
  /** The person has not written yet, so there is no window to reply in. */
  | "never_opened"
  /** The platform has no reply window rule. */
  | "no_window";

export type ReplyWindowState = {
  status: ReplyWindowStatus;
  /** True when a message may be sent now. */
  canSend: boolean;
  expiresAt: Date | null;
  /** Milliseconds left. Null when there is no window. 0 when closed. */
  remainingMs: number | null;
  windowHours: number | null;
};

export function getReplyWindowHours(platform: PlatformId): number | null {
  return REPLY_WINDOW_HOURS[platform] ?? null;
}

function toDate(value: Date | string | null | undefined): Date | null {
  if (value === null || value === undefined) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** When the window that `lastInboundAt` opened ends. Null without a window rule or an inbound message. */
export function computeReplyWindowExpiry(
  platform: PlatformId,
  lastInboundAt: Date | string | null | undefined,
): Date | null {
  const hours = getReplyWindowHours(platform);
  const last = toDate(lastInboundAt);
  if (hours === null || last === null) return null;
  return new Date(last.getTime() + hours * HOUR_MS);
}

export type ReplyWindowInput = {
  platform: PlatformId;
  /** Time of the person's last inbound message. */
  lastInboundAt: Date | string | null | undefined;
  now: Date;
};

export function getReplyWindowState({ platform, lastInboundAt, now }: ReplyWindowInput): ReplyWindowState {
  const windowHours = getReplyWindowHours(platform);
  if (windowHours === null) {
    return { status: "no_window", canSend: true, expiresAt: null, remainingMs: null, windowHours: null };
  }
  const expiresAt = computeReplyWindowExpiry(platform, lastInboundAt);
  if (expiresAt === null) {
    return { status: "never_opened", canSend: false, expiresAt: null, remainingMs: null, windowHours };
  }
  const remainingMs = expiresAt.getTime() - now.getTime();
  if (remainingMs <= 0) {
    return { status: "closed", canSend: false, expiresAt, remainingMs: 0, windowHours };
  }
  return {
    status: remainingMs <= REPLY_WINDOW_WARNING_MS ? "closing_soon" : "open",
    canSend: true,
    expiresAt,
    remainingMs,
    windowHours,
  };
}

/** `3h`, `45m`, `1m`. Hours round down, minutes round up, so the text never promises extra time. */
export function formatRemaining(remainingMs: number): string {
  if (remainingMs >= HOUR_MS) return `${Math.floor(remainingMs / HOUR_MS)}h`;
  return `${Math.max(1, Math.ceil(remainingMs / MINUTE_MS))}m`;
}

/**
 * One sentence for the reply box.
 * @param platformLabel Display name, for example "Instagram".
 */
export function describeReplyWindow(state: ReplyWindowState, platformLabel: string): string {
  switch (state.status) {
    case "open":
    case "closing_soon":
      return `Reply window closes in ${formatRemaining(state.remainingMs ?? 0)}`;
    case "closed":
      return `The reply window is closed. ${platformLabel} allows a reply only within ${state.windowHours} hours of the person's last message. You can reply again after they write to you.`;
    case "never_opened":
      return `This person has not written yet. ${platformLabel} allows a message only as a reply, within ${state.windowHours} hours of their last message.`;
    case "no_window":
      return "No reply window applies to this conversation.";
  }
}
