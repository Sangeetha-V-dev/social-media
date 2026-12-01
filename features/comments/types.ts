import type { PlatformId } from "@/config/platforms";

/** Client-safe types of the comments feature. Timestamps are ISO strings. */

export const COMMENT_STATUSES = ["new", "read", "replied", "archived", "deleted"] as const;
export type CommentStatus = (typeof COMMENT_STATUSES)[number];

export const COMMENT_STATUS_LABELS: Readonly<Record<CommentStatus, string>> = {
  new: "New",
  read: "Read",
  replied: "Replied",
  archived: "Archived",
  deleted: "Deleted",
};

/** Statuses a member can set by hand. `replied` and `deleted` follow from what happened. */
export const SETTABLE_COMMENT_STATUSES = ["new", "read", "archived"] as const;
export type SettableCommentStatus = (typeof SETTABLE_COMMENT_STATUSES)[number];

export const COMMENT_SENTIMENTS = ["positive", "neutral", "negative"] as const;
export type CommentSentiment = (typeof COMMENT_SENTIMENTS)[number];

export const COMMENT_SENTIMENT_LABELS: Readonly<Record<CommentSentiment, string>> = {
  positive: "Positive",
  neutral: "Neutral",
  negative: "Negative",
};

/** Filter value for comments that have no sentiment label yet. */
export const SENTIMENT_UNLABELLED = "unlabelled";

/**
 * `active` (the default) is everything that still matters: new, read and replied.
 * Deleted comments are never listed.
 */
export const COMMENT_STATUS_FILTERS = ["active", "new", "read", "replied", "archived"] as const;
export type CommentStatusFilter = (typeof COMMENT_STATUS_FILTERS)[number];

export type CommentFilters = {
  accountId?: string;
  sentiment?: CommentSentiment | typeof SENTIMENT_UNLABELLED;
  status?: CommentStatusFilter;
};

export type CommentAccountDto = {
  id: string;
  platform: PlatformId;
  displayName: string;
  username: string | null;
  avatarUrl: string | null;
};

/** One control of the reply drawer: usable, or disabled with the reason to show. */
export type CommentCapabilityDto = { allowed: boolean; reason: string | null };

export type CommentCapabilitiesDto = {
  reply: CommentCapabilityDto;
  hide: CommentCapabilityDto;
  delete: CommentCapabilityDto;
};

export type CommentDto = {
  id: string;
  socialAccountId: string;
  platform: PlatformId;
  externalPostId: string;
  parentCommentId: string | null;
  /** `outbound` is a comment written by the connected account itself. */
  direction: "inbound" | "outbound";
  /** Untrusted text from the platform. */
  authorName: string | null;
  authorAvatarUrl: string | null;
  /** Untrusted text from the platform. Render as text only. */
  body: string;
  status: CommentStatus;
  isHidden: boolean;
  /** Null until the AI phase labels it. Shown as "—", never guessed. */
  sentiment: CommentSentiment | null;
  assignedTo: string | null;
  platformCreatedAt: string;
};

export type CommentPostDto = {
  externalPostId: string;
  /** Set when the post was published from this app. */
  postVariantId: string | null;
  /** The first characters of the post's text, when the post was published from this app. */
  excerpt: string | null;
  /** http(s) address of the post on the platform, when known. */
  url: string | null;
};

export type CommentPostGroupDto = {
  /** `<account id>:<external post id>`. */
  key: string;
  account: CommentAccountDto;
  post: CommentPostDto;
  comments: CommentDto[];
};

export type CommentListDto = {
  groups: CommentPostGroupDto[];
  /** Comments on this page. */
  count: number;
  /** Cursor of the next page, or null on the last page. */
  nextCursor: string | null;
};

export type CommentThreadDto = {
  /** The comment that was opened. */
  selectedId: string;
  /** The top-level comment of the thread. */
  root: CommentDto;
  /** Replies, oldest first. */
  replies: CommentDto[];
  account: CommentAccountDto;
  post: CommentPostDto;
  capabilities: CommentCapabilitiesDto;
};
