import type { PlatformId } from "@/config/platforms";

/** Client-safe types of the inbox feature. Timestamps are ISO strings. */

export const CONVERSATION_STATUSES = ["open", "pending", "closed", "spam"] as const;
export type ConversationStatus = (typeof CONVERSATION_STATUSES)[number];

export const CONVERSATION_STATUS_LABELS: Readonly<Record<ConversationStatus, string>> = {
  open: "Open",
  pending: "Pending",
  closed: "Closed",
  spam: "Spam",
};

export type ConversationFilters = {
  /** Default: `open`. */
  status?: ConversationStatus;
  accountId?: string;
};

export type ConversationAccountDto = {
  id: string;
  platform: PlatformId;
  displayName: string;
  username: string | null;
  avatarUrl: string | null;
};

export type ConversationListItemDto = {
  id: string;
  platform: PlatformId;
  accountName: string;
  /** Untrusted text from the platform. */
  participantName: string | null;
  participantAvatarUrl: string | null;
  status: ConversationStatus;
  unreadCount: number;
  lastMessageAt: string | null;
  /** Untrusted text from the platform, at most 140 characters. */
  lastMessagePreview: string | null;
  assignedTo: string | null;
};

export type ConversationListDto = {
  items: ConversationListItemDto[];
  nextCursor: string | null;
};

export const MESSAGE_TYPES = ["text", "image", "video", "audio", "file", "template", "system"] as const;
export type MessageType = (typeof MESSAGE_TYPES)[number];

export const MESSAGE_TYPE_LABELS: Readonly<Record<MessageType, string>> = {
  text: "Message",
  image: "Image",
  video: "Video",
  audio: "Audio message",
  file: "File",
  template: "Template message",
  system: "System message",
};

export type MessageAttachmentDto = {
  type: MessageType;
  /** http(s) address on the platform's CDN (it can expire), or null. Never embedded, only linked. */
  url: string | null;
};

export type MessageDto = {
  id: string;
  direction: "inbound" | "outbound";
  senderType: "contact" | "member" | "automation";
  /** The member who sent it from this app, when known. */
  sentBy: string | null;
  messageType: MessageType;
  /** Untrusted text from the platform. Render as text only. */
  body: string | null;
  attachments: MessageAttachmentDto[];
  status: "received" | "queued" | "sent" | "delivered" | "read" | "failed";
  /** When the platform says the message was written (falls back to when it was stored). */
  sentAt: string;
};

export type MessagingCapabilityDto = { allowed: boolean; reason: string | null };

export type ConversationDto = {
  id: string;
  platform: PlatformId;
  account: ConversationAccountDto;
  /** Untrusted text from the platform. */
  participantName: string | null;
  participantAvatarUrl: string | null;
  status: ConversationStatus;
  unreadCount: number;
  assignedTo: string | null;
  lastMessageAt: string | null;
  /** Time of the person's last message: the reply window is counted from here. */
  lastInboundAt: string | null;
  createdAt: string;
  /** Whether this account can send messages at all, with the reason when it cannot. */
  send: MessagingCapabilityDto;
  /** Platform limit of one message. Null when the platform states none. */
  textLimit: { max: number; unit: "bytes" | "characters" } | null;
  /** Oldest first. The most recent messages only. */
  messages: MessageDto[];
  /** True when older messages exist that are not included. */
  hasOlderMessages: boolean;
};
