import "server-only";

import type { PlatformId } from "@/config/platforms";

/**
 * Contract between the app and every social platform adapter.
 * Design: docs/SOCIAL_API_INTEGRATIONS.md section 6.1.
 *
 * Failures are thrown as `SocialApiError` (errors.ts). `publish()` returns `done` or
 * `continue`; `runPublishStep()` (publish-outcome.ts) turns a thrown error into the
 * `retryable` / `permanent` / `unknown_outcome` kinds the scheduler acts on.
 */

export type Platform = PlatformId;

// ---------------------------------------------------------------------------
// Secrets
// ---------------------------------------------------------------------------

const secretValues = new WeakMap<Secret, string>();

/**
 * Holds a token so it cannot leak by accident: `String(secret)`, template strings,
 * `JSON.stringify` and `console.log` all give `[REDACTED]`. Only `reveal()` returns the value,
 * and it is called only where the value is put on the wire or encrypted for storage.
 */
export class Secret {
  constructor(value: string) {
    secretValues.set(this, value);
  }

  reveal(): string {
    return secretValues.get(this) ?? "";
  }

  toString(): string {
    return "[REDACTED]";
  }

  toJSON(): string {
    return "[REDACTED]";
  }

  [Symbol.for("nodejs.util.inspect.custom")](): string {
    return "[REDACTED]";
  }
}

// ---------------------------------------------------------------------------
// Capabilities
// ---------------------------------------------------------------------------

export interface PlatformCapabilities {
  publish: {
    text: boolean;
    image: boolean;
    video: boolean;
    carousel: boolean;
    story: boolean;
    poll: boolean;
    link: boolean;
  };
  comments: { read: boolean; reply: boolean; hide: boolean; delete: boolean };
  messaging: { read: boolean; send: boolean; replyWindowHours: number | null };
  analytics: { account: boolean; post: boolean };
  webhooks: boolean;
  limits: { maxTextLength: number; maxMedia: number; maxHashtags?: number };
}

// ---------------------------------------------------------------------------
// Connection
// ---------------------------------------------------------------------------

export interface TokenSet {
  accessToken: Secret;
  refreshToken: Secret | null;
  /** For example `bearer`, `page`. Stored in `social_account_credentials.token_type`. */
  tokenType: string | null;
  /** Null when the platform gives no expiry (Facebook Page tokens). */
  accessTokenExpiresAt: Date | null;
  refreshTokenExpiresAt: Date | null;
  /** Scopes the platform reported as granted. Empty when the platform does not report them. */
  scopes: string[];
  /** When this token was issued (needed for Instagram's "at least 24 hours old" refresh rule). */
  obtainedAt: Date;
}

/** Decrypted credentials of one connected account. Produced only by oauth/tokens.ts. */
export interface Credentials extends TokenSet {
  socialAccountId: string;
  workspaceId: string;
}

export type SocialAccountType =
  | "page"
  | "business"
  | "creator"
  | "profile"
  | "organization"
  | "channel"
  | "bot"
  | "phone_number"
  | "user";

export interface ConnectableAccount {
  externalAccountId: string;
  accountType: SocialAccountType;
  displayName: string;
  username: string | null;
  avatarUrl: string | null;
  profileUrl: string | null;
  /** Non-secret platform data for `social_accounts.metadata`. */
  metadata: Record<string, string | number | boolean | null>;
  /**
   * Credentials of this account when they differ from the login's token set
   * (a Facebook Page has its own Page token). Null: store the login's token set.
   */
  tokens: TokenSet | null;
  /** Why this account cannot be connected (for example missing Page task). Null when it can. */
  unavailableReason: string | null;
}

/** Everything an adapter needs to act for one connected account. Built by oauth/tokens.ts. */
export interface AdapterContext {
  socialAccountId: string;
  workspaceId: string;
  platform: Platform;
  externalAccountId: string;
  accessToken: Secret;
  grantedScopes: readonly string[];
  /** `social_accounts.metadata` (non-secret). */
  metadata: Readonly<Record<string, unknown>>;
  /** Clock, for tests. */
  now?: () => Date;
}

// ---------------------------------------------------------------------------
// Publishing
// ---------------------------------------------------------------------------

export type MediaKind = "image" | "video" | "gif" | "document";

export interface PublishMedia {
  kind: MediaKind;
  /**
   * HTTPS URL the platform (or the adapter) can read the file from: a short-lived signed
   * Storage URL created at publish time. Never logged.
   */
  url: string;
  mimeType: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  altText: string | null;
}

export interface PublishInput {
  text: string;
  /** Link to attach (Facebook link post, LinkedIn article). */
  linkUrl: string | null;
  media: PublishMedia[];
  /** `post_variants.platform_options`; each adapter validates it with its own schema. */
  options: Readonly<Record<string, unknown>>;
  /** `scheduled_posts.idempotency_key`. Sent to the platform where it has an idempotency feature. */
  idempotencyKey: string;
}

export interface ValidationIssue {
  /** Stable machine code, for example `text_too_long`. */
  code: string;
  /** Which part of the post: `text`, `media`, `media[2]`, `options.title`, `linkUrl`. */
  field: string;
  /** Plain-language reason, safe to show to the user. */
  message: string;
  /** The documented limit that was broken, when there is one. */
  limit?: number;
  /** `warning` does not block scheduling. */
  severity: "error" | "warning";
}

/** Resume data saved in `scheduled_posts.platform_state`. JSON only; never contains tokens. */
export type PublishState = { readonly [key: string]: JsonValue };

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

export type PublishStepResult =
  | { kind: "done"; externalPostId: string; externalPostUrl: string | null }
  | { kind: "continue"; state: PublishState; retryAfterSeconds: number };

export interface PostFingerprint {
  text: string;
  /** Title for platforms that have one (YouTube). */
  title: string | null;
  /** Only posts created at or after this instant can match (the time the job was first sent). */
  notBefore: Date;
  /** Resume state of the job, when one was saved (it may already hold the platform's id). */
  state: PublishState | null;
}

export interface ExternalPost {
  externalPostId: string;
  externalPostUrl: string | null;
  publishedAt: Date | null;
}

// ---------------------------------------------------------------------------
// Engagement
// ---------------------------------------------------------------------------

export interface SyncCursor {
  /** Opaque paging cursor returned by the previous page. Null for the first page. */
  cursor: string | null;
  /** Only items newer than this are wanted (the adapter stops paging when it can). */
  since: Date | null;
  /** The platform post whose comments are read. Required by platforms that list per post. */
  externalPostId?: string;
  limit?: number;
}

export interface Page<T> {
  items: T[];
  /** Null when there is no further page. */
  nextCursor: string | null;
}

export interface ExternalRef {
  externalId: string;
  url: string | null;
}

export interface NormalisedComment {
  externalCommentId: string;
  externalPostId: string;
  externalParentId: string | null;
  authorExternalId: string | null;
  authorName: string | null;
  authorAvatarUrl: string | null;
  /** Untrusted text from the platform. Render as text only. */
  body: string;
  isHidden: boolean;
  /** True when the connected account itself wrote the comment. */
  isOwn: boolean;
  platformCreatedAt: Date;
}

export interface ReplyInput {
  externalCommentId: string;
  /** The post the comment belongs to. Some platforms need it to build the request. */
  externalPostId: string;
  text: string;
}

export type MessageType = "text" | "image" | "video" | "audio" | "file" | "template" | "system";

export interface NormalisedAttachment {
  type: MessageType;
  /** Platform CDN URL. It can expire; untrusted. */
  url: string | null;
}

export interface NormalisedMessage {
  externalMessageId: string;
  direction: "inbound" | "outbound";
  messageType: MessageType;
  /** Untrusted text from the platform. */
  body: string | null;
  attachments: NormalisedAttachment[];
  senderExternalId: string | null;
  platformCreatedAt: Date;
}

export interface NormalisedConversation {
  externalConversationId: string;
  participantExternalId: string | null;
  participantName: string | null;
  participantAvatarUrl: string | null;
  lastMessageAt: Date | null;
  /** The most recent messages the platform returned with the conversation. */
  messages: NormalisedMessage[];
}

export interface SendMessageInput {
  /** The platform's id of the person (page-scoped / Instagram-scoped id). */
  recipientExternalId: string;
  text: string;
  /**
   * Time of the person's last inbound message. The adapter refuses to send outside the
   * platform's reply window instead of letting the platform reject it.
   */
  lastInboundAt: Date | null;
  /**
   * Use the platform's human-agent extension of the reply window (Meta: 7 days). Only for a
   * message written by a person, and only when the app has been approved for it.
   */
  humanAgent?: boolean;
}

// ---------------------------------------------------------------------------
// Analytics
// ---------------------------------------------------------------------------

export interface DateRange {
  /** Inclusive start (UTC instant). */
  since: Date;
  /** Exclusive end (UTC instant). */
  until: Date;
}

/**
 * Metric columns of `analytics_snapshots`. `null` means "the platform does not provide it",
 * never zero. Adapters never estimate or derive a missing value.
 */
export interface MetricValues {
  impressions: number | null;
  views: number | null;
  reach: number | null;
  likes: number | null;
  commentsCount: number | null;
  shares: number | null;
  saves: number | null;
  clicks: number | null;
  followers: number | null;
}

export interface AccountMetrics extends MetricValues {
  /** Day in UTC, `YYYY-MM-DD`. */
  date: string;
  /** Original platform metric names and values. */
  raw: Record<string, number | null>;
}

export interface PostMetrics extends MetricValues {
  externalPostId: string;
  capturedAt: Date;
  raw: Record<string, number | null>;
}

// ---------------------------------------------------------------------------
// Webhooks
// ---------------------------------------------------------------------------

export type NormalisedEvent =
  | {
      type: "comment";
      action: "created" | "edited" | "deleted" | "hidden" | "unhidden";
      externalAccountId: string;
      /** Stable key for `webhook_events` de-duplication. */
      dedupeKey: string;
      /** Null for deletions, where the platform sends only ids. */
      comment: NormalisedComment | null;
      externalCommentId: string;
      occurredAt: Date | null;
    }
  | {
      type: "message";
      action: "received" | "echo";
      externalAccountId: string;
      dedupeKey: string;
      externalConversationId: string | null;
      participantExternalId: string;
      message: NormalisedMessage;
      occurredAt: Date | null;
    }
  | {
      type: "post";
      action: "published" | "updated" | "deleted";
      externalAccountId: string;
      dedupeKey: string;
      externalPostId: string;
      occurredAt: Date | null;
    };

// ---------------------------------------------------------------------------
// Adapter
// ---------------------------------------------------------------------------

export interface SocialAdapter {
  platform: Platform;
  /** Everything the platform's official API can do for this app. See capabilities.ts for per-account derivation. */
  capabilities: PlatformCapabilities;

  // Connection
  getAuthorizationUrl(input: { state: string; codeChallenge?: string; redirectUri: string }): string;
  exchangeCode(input: { code: string; codeVerifier?: string; redirectUri: string }): Promise<TokenSet>;
  refreshToken?(credentials: Credentials): Promise<TokenSet>;
  listConnectableAccounts(tokens: TokenSet): Promise<ConnectableAccount[]>;
  revoke?(credentials: Credentials): Promise<void>;

  // Publishing — resumable so a multi-step upload can continue in a later run
  validatePost(input: PublishInput): ValidationIssue[];
  publish(ctx: AdapterContext, input: PublishInput, state: PublishState | null): Promise<PublishStepResult>;
  findRecentPost?(ctx: AdapterContext, fingerprint: PostFingerprint): Promise<ExternalPost | null>;

  // Engagement
  fetchComments?(ctx: AdapterContext, cursor: SyncCursor): Promise<Page<NormalisedComment>>;
  replyToComment?(ctx: AdapterContext, input: ReplyInput): Promise<ExternalRef>;
  setCommentHidden?(ctx: AdapterContext, id: string, hidden: boolean): Promise<void>;
  deleteComment?(ctx: AdapterContext, id: string): Promise<void>;
  fetchConversations?(ctx: AdapterContext, cursor: SyncCursor): Promise<Page<NormalisedConversation>>;
  sendMessage?(ctx: AdapterContext, input: SendMessageInput): Promise<ExternalRef>;

  // Analytics
  fetchAccountMetrics?(ctx: AdapterContext, range: DateRange): Promise<AccountMetrics[]>;
  fetchPostMetrics?(ctx: AdapterContext, externalPostIds: string[]): Promise<PostMetrics[]>;

  // Webhooks
  verifyWebhook?(rawBody: string, headers: Headers): boolean;
  parseWebhook?(rawBody: string): NormalisedEvent[];
}

/** A metric row with every column "not available". Adapters fill only what the platform returns. */
export function emptyMetricValues(): MetricValues {
  return {
    impressions: null,
    views: null,
    reach: null,
    likes: null,
    commentsCount: null,
    shares: null,
    saves: null,
    clicks: null,
    followers: null,
  };
}
