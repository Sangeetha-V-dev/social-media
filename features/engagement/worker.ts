import "server-only";

import { createHash } from "node:crypto";

import { z } from "zod";

import { PLATFORM_IDS, isPlatformId, type PlatformId } from "@/config/platforms";
import { enqueueAutomationEvent } from "@/lib/automations/events";
import type { CronJobContext, CronJobStats } from "@/lib/cron/run-job";
import { logger } from "@/lib/logger";
import { toSocialApiError } from "@/lib/social/errors";
import { getAdapterContext } from "@/lib/social/oauth/tokens";
import { getAdapter as getRegisteredAdapter, isPlatformAvailable } from "@/lib/social/registry";
import type {
  AdapterContext,
  NormalisedComment,
  NormalisedEvent,
  NormalisedMessage,
  SocialAdapter,
} from "@/lib/social/types";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Database, Json } from "@/types/database.types";

import { resolveEngagementCapabilities } from "./capabilities";
import {
  IngestError,
  ensureConversation,
  ingestComment,
  ingestMessage,
  markCommentDeleted,
  setCommentHiddenFlag,
  type EngagementDb,
  type IngestAccount,
} from "./ingest";

/**
 * Background side of comments and the inbox (docs/PROJECT_ARCHITECTURE.md section 7):
 *
 * - `storeWebhookDelivery`  — the webhook route stores a verified delivery in `webhook_events`.
 * - `processWebhookEvent`   — turns one stored event into comment / message rows. Idempotent.
 * - `runSyncEngagement`     — the cron job: retries stored events and polls the platforms.
 *
 * Uses the secret-key client. Every write is scoped to the workspace of an account that was
 * looked up in the database by the platform's account id; nothing in a payload can choose
 * the workspace.
 */

export type EngagementDeps = {
  admin?: EngagementDb;
  now?: () => Date;
  /** Adapter lookup. Defaults to the registry. */
  getAdapter?: (platform: PlatformId) => SocialAdapter;
  /** Token loading. Defaults to `getAdapterContext`. */
  getContext?: (ref: { socialAccountId: string; workspaceId: string }) => Promise<AdapterContext>;
  /** Limits a sync run to these accounts and their stored events (integration tests). */
  accountIds?: readonly string[];
  /** The run stops taking new work after this long. */
  timeBudgetMs?: number;
  /**
   * Runs after the sync: labels the sentiment of new comments. Injected by the cron route
   * (a feature does not import another feature's worker); the counters it returns are added
   * to the job's stats. A failure is logged and never fails the sync.
   */
  runSentiment?: (budget: { remainingMs: number }) => Promise<CronJobStats>;
};

// ---------------------------------------------------------------------------
// Stored event format
// ---------------------------------------------------------------------------

const PAYLOAD_VERSION = 1;

const storedDate = z
  .string()
  .refine((value) => !Number.isNaN(Date.parse(value)), "Invalid date")
  .transform((value) => new Date(value));

const storedComment = z.object({
  externalCommentId: z.string().min(1),
  externalPostId: z.string().min(1),
  externalParentId: z.string().nullable(),
  authorExternalId: z.string().nullable(),
  authorName: z.string().nullable(),
  authorAvatarUrl: z.string().nullable(),
  body: z.string(),
  isHidden: z.boolean(),
  isOwn: z.boolean(),
  platformCreatedAt: storedDate,
});

const messageType = z.enum(["text", "image", "video", "audio", "file", "template", "system"]);

const storedMessage = z.object({
  externalMessageId: z.string().min(1),
  direction: z.enum(["inbound", "outbound"]),
  messageType,
  body: z.string().nullable(),
  attachments: z.array(z.object({ type: messageType, url: z.string().nullable() })),
  senderExternalId: z.string().nullable(),
  platformCreatedAt: storedDate,
});

const storedEvent = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("comment"),
    action: z.enum(["created", "edited", "deleted", "hidden", "unhidden"]),
    externalAccountId: z.string().min(1),
    dedupeKey: z.string().min(1),
    comment: storedComment.nullable(),
    externalCommentId: z.string().min(1),
    occurredAt: storedDate.nullable(),
  }),
  z.object({
    type: z.literal("message"),
    action: z.enum(["received", "echo"]),
    externalAccountId: z.string().min(1),
    dedupeKey: z.string().min(1),
    externalConversationId: z.string().nullable(),
    participantExternalId: z.string().min(1),
    message: storedMessage,
    occurredAt: storedDate.nullable(),
  }),
  z.object({
    type: z.literal("post"),
    action: z.enum(["published", "updated", "deleted"]),
    externalAccountId: z.string().min(1),
    dedupeKey: z.string().min(1),
    externalPostId: z.string().min(1),
    occurredAt: storedDate.nullable(),
  }),
]);

const storedPayload = z.object({ v: z.literal(PAYLOAD_VERSION), event: storedEvent });

/** What goes into `webhook_events.payload` for one event. Dates become ISO strings. */
export function serialiseEvent(event: NormalisedEvent): NonNullable<Json> {
  return { v: PAYLOAD_VERSION, event: JSON.parse(JSON.stringify(event)) as Json };
}

/** Reads a stored payload back. Null for a delivery without events and for an unknown format. */
export function parseStoredEvent(payload: unknown): NormalisedEvent | null {
  const parsed = storedPayload.safeParse(payload);
  return parsed.success ? parsed.data.event : null;
}

export type WebhookEventRow = {
  id: string;
  platform: string;
  payload: Json;
  status?: string;
  /** How often processing this event has failed so far. */
  attempts?: number;
};

const EVENT_COLUMNS = "id, platform, payload, status, attempts";

/**
 * Retries of a stored event that failed: wait 5 minutes, 30 minutes, 2 hours, then 6 hours.
 * After `maxAttempts` failures the event stays `failed` and is not tried again.
 */
export const WEBHOOK_RETRY = {
  maxAttempts: 5,
  backoffMs: [5 * 60_000, 30 * 60_000, 2 * 3_600_000, 6 * 3_600_000],
} as const;

/** When an event that has now failed `attempts` times may be tried again. Null = never. */
export function nextWebhookAttemptAt(attempts: number, now: Date): Date | null {
  if (attempts >= WEBHOOK_RETRY.maxAttempts) return null;
  const index = Math.min(Math.max(attempts, 1), WEBHOOK_RETRY.backoffMs.length) - 1;
  const delay = WEBHOOK_RETRY.backoffMs[index];
  return delay === undefined ? null : new Date(now.getTime() + delay);
}

type WebhookEventInsert = Database["public"]["Tables"]["webhook_events"]["Insert"];

/**
 * Stores a delivery whose signature has been verified: one row per event, keyed by the
 * event's own dedupe key, so a repeated delivery adds nothing. A verified delivery without
 * any event this app handles is stored once (keyed by the SHA-256 of the body) as `ignored`,
 * without its content.
 *
 * @returns The rows that were new. Events stored by an earlier delivery are not returned.
 */
export async function storeWebhookDelivery(
  platform: PlatformId,
  rawBody: string,
  events: readonly NormalisedEvent[],
  deps: Pick<EngagementDeps, "admin"> = {},
): Promise<WebhookEventRow[]> {
  const admin = deps.admin ?? createAdminClient();

  // One delivery can repeat an event; the statement must not hit the same key twice.
  const unique = new Map<string, NormalisedEvent>();
  for (const event of events) if (!unique.has(event.dedupeKey)) unique.set(event.dedupeKey, event);

  const rows: WebhookEventInsert[] =
    unique.size > 0
      ? [...unique.values()].map((event) => ({
          platform,
          dedupe_key: event.dedupeKey,
          payload: serialiseEvent(event),
          status: "received",
        }))
      : [
          {
            platform,
            dedupe_key: `sha256:${createHash("sha256").update(rawBody, "utf8").digest("hex")}`,
            payload: { v: PAYLOAD_VERSION, unhandled: true, bytes: Buffer.byteLength(rawBody, "utf8") },
            status: "ignored",
          },
        ];

  const { data, error } = await admin
    .from("webhook_events")
    .upsert(rows, { onConflict: "platform,dedupe_key", ignoreDuplicates: true })
    .select(EVENT_COLUMNS);
  if (error) throw new IngestError("webhook_events.insert", error.code ?? null);
  return (data ?? []).filter((row) => row.status === "received");
}

// ---------------------------------------------------------------------------
// Processing one stored event
// ---------------------------------------------------------------------------

export type ProcessOutcome = {
  status: "processed" | "ignored" | "failed";
  /** Rows that did not exist before this call. */
  comments: number;
  messages: number;
};

type AccountRow = {
  id: string;
  workspace_id: string;
  platform: string;
  external_account_id: string;
};

/**
 * Tells the automation queue about a newly stored comment or message.
 * Only a contact's inbound item can start a workflow: our own replies, platform
 * echoes and automation sends are marked "own" and are ignored there (loop protection).
 * enqueueAutomationEvent never throws.
 */
async function emitEngagementEvent(
  type: "comment_received" | "message_received",
  account: IngestAccount,
  entityId: string,
  occurredAt: Date,
  fromContact: boolean,
): Promise<void> {
  await enqueueAutomationEvent({
    type,
    workspaceId: account.workspaceId,
    socialAccountId: account.id,
    entityId,
    occurredAt,
    origin: fromContact ? "contact" : "own",
  });
}

function toIngestAccount(row: AccountRow, platform: PlatformId): IngestAccount {
  return { id: row.id, workspaceId: row.workspace_id, platform, externalAccountId: row.external_account_id };
}

async function applyEvent(
  db: EngagementDb,
  account: IngestAccount,
  event: NormalisedEvent,
): Promise<{ comments: number; messages: number }> {
  if (event.type === "comment") {
    if (event.action === "deleted") {
      await markCommentDeleted(db, account, event.externalCommentId);
      return { comments: 0, messages: 0 };
    }
    let inserted = 0;
    if (event.comment) {
      const result = await ingestComment(db, account, event.comment);
      inserted = result.inserted ? 1 : 0;
      if (result.inserted) {
        await emitEngagementEvent(
          "comment_received",
          account,
          result.id,
          event.comment.platformCreatedAt,
          !event.comment.isOwn,
        );
      }
    }
    if (event.action === "hidden" || event.action === "unhidden") {
      await setCommentHiddenFlag(db, account, event.externalCommentId, event.action === "hidden");
    }
    return { comments: inserted, messages: 0 };
  }

  if (event.type === "message") {
    const conversation = await ensureConversation(db, account, {
      externalConversationId: event.externalConversationId,
      participantExternalId: event.participantExternalId,
    });
    const result = await ingestMessage(db, account, conversation.id, event.message);
    if (result.inserted) {
      const fromContact = event.action !== "echo" && event.message.direction === "inbound";
      await emitEngagementEvent(
        "message_received",
        account,
        result.id,
        event.message.platformCreatedAt,
        fromContact,
      );
    }
    return { comments: 0, messages: result.inserted ? 1 : 0 };
  }

  return { comments: 0, messages: 0 };
}

function failureText(error: unknown): string {
  // Short and without content: the details are in the server log.
  if (error instanceof IngestError) return `${error.step}${error.dbCode ? ` (${error.dbCode})` : ""}`.slice(0, 200);
  return (error instanceof Error ? error.name : "UnknownError").slice(0, 200);
}

/**
 * Turns one stored webhook event into rows. Safe to call any number of times for the same
 * event: comments and messages are upserted on their external ids.
 *
 * - An event for an account that is not connected (or was disconnected) is `ignored`.
 * - A database problem marks the event `failed` and counts the attempt; the sync job retries
 *   it with a growing delay and gives up after `WEBHOOK_RETRY.maxAttempts` failures.
 * - Never throws.
 */
export async function processWebhookEvent(
  eventRow: WebhookEventRow,
  deps: Pick<EngagementDeps, "admin" | "now"> = {},
): Promise<ProcessOutcome> {
  const admin = deps.admin ?? createAdminClient();
  const now = deps.now?.() ?? new Date();
  const log = logger.child({ webhookEventId: eventRow.id, platform: eventRow.platform });

  const finish = async (
    status: ProcessOutcome["status"],
    extra: { workspaceId?: string | null; socialAccountId?: string | null; errorMessage?: string | null } = {},
  ) => {
    const attempts = (eventRow.attempts ?? 0) + 1;
    const { error } = await admin
      .from("webhook_events")
      .update({
        status,
        error_message: extra.errorMessage ?? null,
        processed_at: status === "failed" ? null : now.toISOString(),
        ...(status === "failed"
          ? { attempts, next_attempt_at: nextWebhookAttemptAt(attempts, now)?.toISOString() ?? null }
          : { next_attempt_at: null }),
        ...(extra.workspaceId ? { workspace_id: extra.workspaceId } : {}),
        ...(extra.socialAccountId ? { social_account_id: extra.socialAccountId } : {}),
      })
      .eq("id", eventRow.id);
    if (error) log.warn("engagement.webhook.status_not_saved", { code: error.code });
  };

  let scope: { workspaceId: string | null; socialAccountId: string | null } = {
    workspaceId: null,
    socialAccountId: null,
  };

  try {
    const event = parseStoredEvent(eventRow.payload);
    if (!event || !isPlatformId(eventRow.platform) || event.type === "post") {
      // Post notifications (YouTube uploads) carry nothing for comments or the inbox.
      await finish("ignored");
      return { status: "ignored", comments: 0, messages: 0 };
    }
    const platform = eventRow.platform;

    const { data: accounts, error } = await admin
      .from("social_accounts")
      .select("id, workspace_id, platform, external_account_id")
      .eq("platform", platform)
      .eq("external_account_id", event.externalAccountId)
      .neq("status", "disconnected");
    if (error) throw new IngestError("social_accounts.find", error.code ?? null);

    if (!accounts || accounts.length === 0) {
      await finish("ignored");
      return { status: "ignored", comments: 0, messages: 0 };
    }

    // The same Page can be connected in more than one workspace: each gets its own rows.
    const first = accounts[0];
    scope =
      accounts.length === 1 && first
        ? { workspaceId: first.workspace_id, socialAccountId: first.id }
        : scope;

    let comments = 0;
    let messages = 0;
    for (const row of accounts) {
      const result = await applyEvent(admin, toIngestAccount(row, platform), event);
      comments += result.comments;
      messages += result.messages;
    }

    await finish("processed", scope);
    return { status: "processed", comments, messages };
  } catch (error) {
    log.error("engagement.webhook.processing_failed", {
      reason: failureText(error),
    });
    await finish("failed", { ...scope, errorMessage: failureText(error) });
    return { status: "failed", comments: 0, messages: 0 };
  }
}

// ---------------------------------------------------------------------------
// Sync job
// ---------------------------------------------------------------------------

export const SYNC_ENGAGEMENT = {
  /** Stop taking new work after this long; the route's `maxDuration` is 300 seconds. */
  timeBudgetMs: 240_000,
  /** Stored events retried per run. */
  retryBatch: 50,
  /** A `received` event older than this was never processed (its `after()` did not finish). */
  staleReceivedMs: 2 * 60_000,
  /** Events older than this are not retried: the platforms stop redelivering after 36 hours too. */
  retryMaxAgeMs: 36 * 3_600_000,
  /**
   * Accounts read per run, least recently attempted first (`engagement_sync_attempted_at`).
   * Every attempt is recorded, failed or not, so an account that keeps failing goes to the
   * back like any other. The time budget, not this number, is what normally ends a run.
   */
  accountBatch: 1000,
  /** Recent posts whose comments are polled on platforms that list comments per post. */
  postsPerAccount: 3,
  /** Pages read per comment listing in one run. */
  maxPages: 3,
  pageSize: 50,
  conversationLimit: 10,
  /**
   * The cursor is moved back by this much on every read. Platform timestamps are per second,
   * a webhook can store a newer row before an older one, and replies sent from the app are
   * stamped with our clock: without an overlap those older rows would never be read. Reading
   * a row twice costs nothing, the writes are idempotent.
   */
  cursorOverlapMs: 10 * 60_000,
} as const;

const withOverlap = (latest: Date | null) =>
  latest === null ? null : new Date(latest.getTime() - SYNC_ENGAGEMENT.cursorOverlapMs);

type SyncCounters = { comments: number; messages: number; /** False when the account has nothing to poll. */ polled: boolean };

async function retryStoredEvents(
  admin: EngagementDb,
  deps: EngagementDeps,
  now: Date,
  outOfTime: () => boolean,
): Promise<{ retried: number; processed: number; failed: number }> {
  const stale = new Date(now.getTime() - SYNC_ENGAGEMENT.staleReceivedMs).toISOString();
  const oldest = new Date(now.getTime() - SYNC_ENGAGEMENT.retryMaxAgeMs).toISOString();

  // A failed event waits for its back-off and is left alone once it has used its attempts.
  const dueFailure =
    `and(status.eq.failed,attempts.lt.${WEBHOOK_RETRY.maxAttempts},` +
    `or(next_attempt_at.is.null,next_attempt_at.lte."${now.toISOString()}"))`;

  let query = admin
    .from("webhook_events")
    .select(EVENT_COLUMNS)
    .or(`${dueFailure},and(status.eq.received,received_at.lt."${stale}")`)
    .gt("received_at", oldest)
    .order("received_at", { ascending: true })
    .limit(SYNC_ENGAGEMENT.retryBatch);
  if (deps.accountIds) query = query.in("social_account_id", [...deps.accountIds]);

  const { data, error } = await query;
  if (error) {
    logger.error("engagement.sync.retry_query_failed", { code: error.code });
    return { retried: 0, processed: 0, failed: 0 };
  }

  const counts = { retried: 0, processed: 0, failed: 0 };
  for (const row of data ?? []) {
    if (outOfTime()) break;
    counts.retried += 1;
    const outcome = await processWebhookEvent(row, { admin, now: deps.now });
    if (outcome.status === "failed") counts.failed += 1;
    else counts.processed += 1;
  }
  return counts;
}

async function latestCommentAt(
  admin: EngagementDb,
  account: IngestAccount,
  externalPostId: string | undefined,
): Promise<Date | null> {
  let query = admin
    .from("comments")
    .select("platform_created_at")
    .eq("workspace_id", account.workspaceId)
    .eq("social_account_id", account.id);
  if (externalPostId) query = query.eq("external_post_id", externalPostId);
  const { data, error } = await query.order("platform_created_at", { ascending: false }).limit(1);
  if (error) throw new IngestError("comments.latest", error.code ?? null);
  const value = data?.[0]?.platform_created_at;
  return value ? new Date(value) : null;
}

async function recentExternalPostIds(admin: EngagementDb, account: IngestAccount): Promise<string[]> {
  const { data, error } = await admin
    .from("post_variants")
    .select("external_post_id")
    .eq("workspace_id", account.workspaceId)
    .eq("social_account_id", account.id)
    .not("external_post_id", "is", null)
    .order("published_at", { ascending: false, nullsFirst: false })
    .limit(SYNC_ENGAGEMENT.postsPerAccount);
  if (error) throw new IngestError("post_variants.recent", error.code ?? null);
  return (data ?? []).flatMap((row) => (row.external_post_id ? [row.external_post_id] : []));
}

const byTime = <T extends { platformCreatedAt: Date }>(a: T, b: T) =>
  a.platformCreatedAt.getTime() - b.platformCreatedAt.getTime();

async function syncComments(
  admin: EngagementDb,
  adapter: SocialAdapter,
  ctx: AdapterContext,
  account: IngestAccount,
  outOfTime: () => boolean,
): Promise<number> {
  if (!adapter.fetchComments) return 0;

  // YouTube lists every thread of the channel in one call; the others list per post.
  const targets: (string | undefined)[] =
    account.platform === "youtube" ? [undefined] : await recentExternalPostIds(admin, account);

  let inserted = 0;
  for (const externalPostId of targets) {
    if (outOfTime()) break;
    // The stored cursor: the newest comment already saved for this account (and post).
    const since = withOverlap(await latestCommentAt(admin, account, externalPostId));
    let cursor: string | null = null;
    for (let page = 0; page < SYNC_ENGAGEMENT.maxPages; page += 1) {
      const result = await adapter.fetchComments(ctx, {
        cursor,
        since,
        ...(externalPostId ? { externalPostId } : {}),
        limit: SYNC_ENGAGEMENT.pageSize,
      });
      // Oldest first, so a parent is stored before its replies.
      const items: NormalisedComment[] = [...result.items].sort(byTime);
      for (const comment of items) {
        const outcome = await ingestComment(admin, account, comment, { trustHidden: true });
        if (outcome.inserted) {
          inserted += 1;
          await emitEngagementEvent(
            "comment_received",
            account,
            outcome.id,
            comment.platformCreatedAt,
            !comment.isOwn,
          );
        }
      }
      cursor = result.nextCursor;
      if (cursor === null || outOfTime()) break;
    }
  }
  return inserted;
}

async function syncMessages(
  admin: EngagementDb,
  adapter: SocialAdapter,
  ctx: AdapterContext,
  account: IngestAccount,
): Promise<number> {
  if (!adapter.fetchConversations) return 0;

  const { data: latest, error } = await admin
    .from("conversations")
    .select("last_message_at")
    .eq("workspace_id", account.workspaceId)
    .eq("social_account_id", account.id)
    .not("last_message_at", "is", null)
    .order("last_message_at", { ascending: false })
    .limit(1);
  if (error) throw new IngestError("conversations.latest", error.code ?? null);
  const since = withOverlap(latest?.[0]?.last_message_at ? new Date(latest[0].last_message_at) : null);

  const page = await adapter.fetchConversations(ctx, {
    cursor: null,
    since,
    limit: SYNC_ENGAGEMENT.conversationLimit,
  });

  let inserted = 0;
  for (const conversation of page.items) {
    if (!conversation.participantExternalId && !conversation.externalConversationId) continue;
    const stored = await ensureConversation(admin, account, {
      externalConversationId: conversation.externalConversationId,
      participantExternalId: conversation.participantExternalId,
      participantName: conversation.participantName,
      participantAvatarUrl: conversation.participantAvatarUrl,
    });
    const messages: NormalisedMessage[] = [...conversation.messages].sort(byTime);
    for (const message of messages) {
      const outcome = await ingestMessage(admin, account, stored.id, message);
      if (outcome.inserted) {
        inserted += 1;
        await emitEngagementEvent(
          "message_received",
          account,
          outcome.id,
          message.platformCreatedAt,
          message.direction === "inbound",
        );
      }
    }
  }
  return inserted;
}

async function syncAccount(
  admin: EngagementDb,
  row: AccountRow & { capabilities: Json },
  platform: PlatformId,
  deps: EngagementDeps,
  outOfTime: () => boolean,
): Promise<SyncCounters> {
  const account = toIngestAccount(row, platform);
  const capabilities = resolveEngagementCapabilities(platform, row.capabilities);
  const wantsComments = capabilities.comments.read.allowed;
  const wantsMessages = capabilities.messaging.read.allowed;
  if (!wantsComments && !wantsMessages) return { comments: 0, messages: 0, polled: false };

  const adapter = (deps.getAdapter ?? getRegisteredAdapter)(platform);
  const ref = { socialAccountId: account.id, workspaceId: account.workspaceId };
  const ctx = await (deps.getContext ? deps.getContext(ref) : getAdapterContext(ref, { admin }));

  const comments = wantsComments ? await syncComments(admin, adapter, ctx, account, outOfTime) : 0;
  const messages = wantsMessages && !outOfTime() ? await syncMessages(admin, adapter, ctx, account) : 0;
  return { comments, messages, polled: true };
}

/**
 * The `sync-engagement` cron job (every 5 minutes):
 *
 * 1. Retries stored webhook events that failed (with back-off, a limited number of times), or
 *    were stored but never processed.
 * 2. Polls each connected account, least recently attempted first: comments (the only source
 *    for YouTube; a fallback for the webhook platforms) and Messenger / Instagram
 *    conversations. The cursor is the newest row already stored, so a run reads only what is new.
 *
 * Stops taking new work when the time budget is used. One account failing never stops the
 * others. Every poll, failed or not, sets `engagement_sync_attempted_at`; only a successful
 * one sets `engagement_synced_at` and `social_accounts.last_synced_at`.
 * Idempotent: overlapping runs write the same rows once.
 *
 * 3. Last, when `deps.runSentiment` is given: sentiment labels for comments that have none.
 */
export async function runSyncEngagement(ctx: CronJobContext, deps: EngagementDeps = {}): Promise<CronJobStats> {
  const stats = await syncEngagement(ctx, deps);
  if (!deps.runSentiment) return stats;

  const budget = deps.timeBudgetMs ?? SYNC_ENGAGEMENT.timeBudgetMs;
  try {
    const sentiment = await deps.runSentiment({ remainingMs: Math.max(0, budget - ctx.elapsedMs()) });
    return { ...stats, ...sentiment };
  } catch (error) {
    logger.error("engagement.sync.sentiment_failed", {
      runId: ctx.runId,
      reason: error instanceof Error ? error.name : "unknown",
    });
    return stats;
  }
}

async function syncEngagement(ctx: CronJobContext, deps: EngagementDeps): Promise<CronJobStats> {
  const admin = deps.admin ?? createAdminClient();
  const now = deps.now?.() ?? new Date();
  const budget = deps.timeBudgetMs ?? SYNC_ENGAGEMENT.timeBudgetMs;
  const outOfTime = () => ctx.elapsedMs() >= budget;

  const retries = await retryStoredEvents(admin, deps, now, outOfTime);

  const stats = {
    webhookEventsRetried: retries.retried,
    webhookEventsProcessed: retries.processed,
    webhookEventsFailed: retries.failed,
    accounts: 0,
    accountsFailed: 0,
    comments: 0,
    messages: 0,
    stoppedEarly: false,
  };

  const platforms = deps.getAdapter ? [...PLATFORM_IDS] : PLATFORM_IDS.filter((id) => isPlatformAvailable(id));
  if (platforms.length === 0) return stats;

  let query = admin
    .from("social_accounts")
    .select("id, workspace_id, platform, external_account_id, capabilities")
    .in("status", ["active", "expiring_soon"])
    .in("platform", platforms)
    .order("engagement_sync_attempted_at", { ascending: true, nullsFirst: true })
    .order("id", { ascending: true })
    .limit(SYNC_ENGAGEMENT.accountBatch);
  if (deps.accountIds) query = query.in("id", [...deps.accountIds]);

  const { data: accounts, error } = await query;
  if (error) {
    logger.error("engagement.sync.accounts_query_failed", { code: error.code });
    return stats;
  }

  for (const row of accounts ?? []) {
    if (outOfTime()) {
      stats.stoppedEarly = true;
      break;
    }
    if (!isPlatformId(row.platform)) continue;
    stats.accounts += 1;
    const attemptedAt = now.toISOString();
    const touch = async (patch: Database["public"]["Tables"]["social_accounts"]["Update"]) => {
      const { error: touchError } = await admin
        .from("social_accounts")
        .update(patch)
        .eq("id", row.id)
        .eq("workspace_id", row.workspace_id);
      if (touchError) logger.warn("engagement.sync.touch_failed", { code: touchError.code });
    };
    try {
      const result = await syncAccount(admin, row, row.platform, deps, outOfTime);
      stats.comments += result.comments;
      stats.messages += result.messages;
      if (!result.polled) {
        // Nothing to ask the platform for: still an attempt, so the account leaves the front.
        await touch({ engagement_sync_attempted_at: attemptedAt });
        continue;
      }
      // Only a sync that worked moves `last_synced_at`: the accounts page shows it as "last synced".
      await touch({
        engagement_sync_attempted_at: attemptedAt,
        engagement_synced_at: attemptedAt,
        last_synced_at: attemptedAt,
      });
    } catch (error) {
      stats.accountsFailed += 1;
      // The attempt is recorded so that this account does not stay first in every run.
      await touch({ engagement_sync_attempted_at: attemptedAt });
      logger.warn("engagement.sync.account_failed", {
        runId: ctx.runId,
        socialAccountId: row.id,
        platform: row.platform,
        error: error instanceof IngestError ? { name: error.name, step: error.step } : toSocialApiError(error).toJSON(),
      });
    }
  }

  return stats;
}
