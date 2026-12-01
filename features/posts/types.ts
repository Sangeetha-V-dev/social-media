import type { PlatformId } from "@/config/platforms";
import type { MediaKind } from "@/features/media/types";

/** Types of posts, the composer and the approval workflow. Pure and client-safe. */

export const POST_STATUSES = [
  "draft",
  "pending_approval",
  "approved",
  "scheduled",
  "publishing",
  "published",
  "partially_published",
  "failed",
  "cancelled",
] as const;
export type PostStatus = (typeof POST_STATUSES)[number];

export const VARIANT_STATUSES = [
  "pending",
  "scheduled",
  "publishing",
  "published",
  "failed",
  "cancelled",
  "needs_verification",
] as const;
export type VariantStatus = (typeof VARIANT_STATUSES)[number];

/** Statuses in which a post's content may still be changed (docs/API_DOCUMENTATION.md 4.6). */
export const EDITABLE_POST_STATUSES: readonly PostStatus[] = ["draft", "pending_approval", "approved", "scheduled"];

/** Tabs of the posts list. `all` has no status filter. */
export const POST_TABS = ["all", "drafts", "scheduled", "published", "failed", "approval"] as const;
export type PostTab = (typeof POST_TABS)[number];

export const POST_TAB_LABELS: Readonly<Record<PostTab, string>> = {
  all: "All",
  drafts: "Drafts",
  scheduled: "Scheduled",
  published: "Published",
  failed: "Failed",
  approval: "Needs approval",
};

export const POST_TAB_STATUSES: Readonly<Record<PostTab, readonly PostStatus[] | null>> = {
  all: null,
  drafts: ["draft"],
  scheduled: ["approved", "scheduled", "publishing"],
  published: ["published", "partially_published"],
  failed: ["failed"],
  approval: ["pending_approval"],
};

export type PostCountsDto = Record<PostTab, number>;

export type PostFilters = {
  tab?: PostTab;
  accountId?: string;
  authorId?: string;
  search?: string;
  /** `YYYY-MM-DD`, inclusive, compared with the creation time in UTC. */
  from?: string;
  to?: string;
};

export type SocialAccountStatus = "active" | "expiring_soon" | "needs_reauth" | "disconnected" | "error";

/**
 * A connected account a post can be addressed to, with what the composer needs to know about
 * its platform. Limits and publish flags come from the capability matrix in lib/social.
 */
export type PublishTargetDto = {
  accountId: string;
  platform: PlatformId;
  displayName: string;
  username: string | null;
  avatarUrl: string | null;
  status: SocialAccountStatus;
  /** False when the platform has no adapter or is switched off in this environment. */
  available: boolean;
  /** Maximum text length of the platform, or null when not known. */
  maxTextLength: number | null;
  maxMedia: number | null;
  supports: { text: boolean; image: boolean; video: boolean; link: boolean };
  /** The platform accepts alt text for images, so the composer asks for it. */
  supportsAltText: boolean;
};

export type PostAuthorDto = { id: string; name: string | null; avatarUrl: string | null };

/** Why an approver sent the post back. Kept until the post is submitted again. */
export type PostRejectionDto = {
  /** Untrusted text written by a member: render as text only. */
  reason: string;
  /** Null when that member has left. */
  by: PostAuthorDto | null;
  at: string | null;
};

/** The target of one variant as lists and the detail page show it. */
export type PostTargetSummaryDto = {
  variantId: string;
  accountId: string;
  platform: PlatformId;
  /** Null when the account row is no longer readable. */
  accountName: string | null;
  status: VariantStatus;
};

export type PostListItemDto = {
  id: string;
  title: string | null;
  /** First part of the base text. */
  excerpt: string;
  status: PostStatus;
  author: PostAuthorDto | null;
  /** True for a post the signed-in user wrote. */
  isOwn: boolean;
  targets: PostTargetSummaryDto[];
  /** ISO timestamps. */
  scheduledAt: string | null;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type PostVariantDto = {
  id: string;
  accountId: string;
  platform: PlatformId;
  /** Null = uses the base text of the post. */
  content: string | null;
  platformOptions: Record<string, unknown>;
  status: VariantStatus;
  externalPostUrl: string | null;
  publishedAt: string | null;
  /** Last failure, written by the publisher in plain language. */
  errorCode: string | null;
  errorMessage: string | null;
  /** The account, or null when it can no longer be read. */
  account: PublishTargetDto | null;
};

export type PostMediaDto = {
  id: string;
  assetId: string;
  position: number;
  /** Alt text for this use; falls back to the asset's own alt text in the composer. */
  altText: string | null;
  /** Set when the file belongs to one variant only; null = every variant. */
  variantAccountId: string | null;
  fileName: string;
  mimeType: string;
  kind: MediaKind;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  /** Short-lived signed URL, or null. */
  previewUrl: string | null;
};

/** A whole post: what the detail page shows and what the composer loads. */
export type PostDto = {
  id: string;
  title: string | null;
  content: string;
  linkUrl: string | null;
  campaignLabel: string | null;
  status: PostStatus;
  source: "manual" | "ai" | "automation";
  author: PostAuthorDto | null;
  isOwn: boolean;
  approvedBy: PostAuthorDto | null;
  approvedAt: string | null;
  /**
   * Set while the post is a draft that was sent back, and only for its author and for
   * members who may approve posts. Null for everybody else.
   */
  rejection: PostRejectionDto | null;
  scheduledAt: string | null;
  /** IANA zone chosen when the post was scheduled. */
  timezone: string | null;
  publishedAt: string | null;
  createdAt: string;
  /** Also the version token for `updatePostAction({ expectedUpdatedAt })`. */
  updatedAt: string;
  variants: PostVariantDto[];
  media: PostMediaDto[];
};

/** What the signed-in user may do with one post. The server re-checks every action. */
export type PostPermissionsDto = {
  canEdit: boolean;
  canDelete: boolean;
  canDuplicate: boolean;
  canSubmit: boolean;
  canApprove: boolean;
  /** Holds `posts.schedule`; the scheduling controls of a later phase read this. */
  canSchedule: boolean;
};

// --- Validation -------------------------------------------------------------------------

export type IssueSeverity = "error" | "warning";

/** One problem found by validation, safe to show as plain text. */
export type PostIssueDto = {
  code: string;
  /** `text`, `media`, `media[2]`, `options.title`, `linkUrl`, `accounts`. */
  field: string;
  message: string;
  severity: IssueSeverity;
  limit?: number;
};

export type VariantValidationDto = {
  accountId: string;
  platform: PlatformId;
  accountName: string;
  issues: PostIssueDto[];
};

export type PostValidationDto = {
  /** Problems of the post as a whole, for example "no account selected". */
  postIssues: PostIssueDto[];
  variants: VariantValidationDto[];
  /** True when any issue has severity `error`: submitting and scheduling are blocked. */
  hasErrors: boolean;
};

// --- Action payloads --------------------------------------------------------------------

export type SavedPostDto = {
  postId: string;
  status: PostStatus;
  /** New version token. */
  updatedAt: string;
};
