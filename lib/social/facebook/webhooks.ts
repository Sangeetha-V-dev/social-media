import "server-only";

import { z } from "zod";

import { env } from "@/config/env";

import { metaSuccessSchema } from "../meta-shared/graph";
import {
  mapMetaMessagingEvent,
  metaMessagingEventSchema,
  verifyMetaChallenge,
  verifyMetaSignature,
} from "../meta-shared/webhooks";
import { parseDate } from "../parse";
import type { AdapterContext, NormalisedEvent } from "../types";

import { facebookCall } from "./client";
import { FACEBOOK_WEBHOOK_FIELDS } from "./constants";

/**
 * Page webhooks: `feed` (comments) and Messenger `messages` / `message_echoes`.
 * https://developers.facebook.com/docs/graph-api/webhooks/reference/page/ (checked 2026-11-29)
 * Meta retries for 36 hours, batches up to 1,000 updates and can repeat events: every event
 * carries a `dedupeKey`.
 */

export function verifyFacebookWebhook(rawBody: string, headers: Headers): boolean {
  return verifyMetaSignature(rawBody, headers.get("x-hub-signature-256"), env.META_APP_SECRET ?? "");
}

/** GET handshake. Returns the challenge to echo, or null to refuse. */
export function verifyFacebookWebhookChallenge(params: URLSearchParams): string | null {
  return verifyMetaChallenge(params, env.META_WEBHOOK_VERIFY_TOKEN);
}

const feedValueSchema = z.object({
  item: z.string().optional(),
  verb: z.string().optional(),
  comment_id: z.string().optional(),
  post_id: z.string().optional(),
  parent_id: z.string().optional(),
  from: z.object({ id: z.string(), name: z.string().optional() }).optional(),
  message: z.string().optional(),
  created_time: z.number().optional(),
});

const payloadSchema = z.object({
  object: z.string(),
  entry: z.array(
    z.object({
      id: z.string(),
      time: z.number().optional(),
      changes: z.array(z.object({ field: z.string(), value: z.unknown() })).optional(),
      messaging: z.array(z.unknown()).optional(),
    }),
  ),
});

const COMMENT_VERBS: Readonly<Record<string, "created" | "edited" | "deleted" | "hidden" | "unhidden">> = {
  add: "created",
  edit: "edited",
  edited: "edited",
  update: "edited",
  remove: "deleted",
  delete: "deleted",
  hide: "hidden",
  unhide: "unhidden",
};

/** Parses a verified body. Unknown objects, fields and malformed items are skipped, never thrown. */
export function parseFacebookWebhook(rawBody: string): NormalisedEvent[] {
  let json: unknown;
  try {
    json = JSON.parse(rawBody);
  } catch {
    return [];
  }
  const payload = payloadSchema.safeParse(json);
  if (!payload.success || payload.data.object !== "page") return [];

  const events: NormalisedEvent[] = [];
  for (const entry of payload.data.entry) {
    for (const change of entry.changes ?? []) {
      if (change.field !== "feed") continue;
      const value = feedValueSchema.safeParse(change.value);
      if (!value.success || value.data.item !== "comment" || !value.data.comment_id) continue;
      const action = COMMENT_VERBS[value.data.verb ?? ""];
      if (!action) continue;
      const { comment_id: commentId, post_id: postId, parent_id: parentId, from, message } = value.data;
      const createdAt = value.data.created_time === undefined ? null : parseDate(value.data.created_time * 1000);
      events.push({
        type: "comment",
        action,
        externalAccountId: entry.id,
        // The same comment can be added, edited and removed: the verb and time are part of the key.
        dedupeKey: `facebook:comment:${commentId}:${action}:${value.data.created_time ?? entry.time ?? 0}`,
        externalCommentId: commentId,
        occurredAt: createdAt,
        comment:
          action === "deleted" || !postId || !createdAt
            ? null
            : {
                externalCommentId: commentId,
                externalPostId: postId,
                // A top-level comment has the post as its `parent_id`.
                externalParentId: parentId && parentId !== postId ? parentId : null,
                authorExternalId: from?.id ?? null,
                authorName: from?.name ?? null,
                authorAvatarUrl: null,
                body: message ?? "",
                isHidden: action === "hidden",
                isOwn: from?.id === entry.id,
                platformCreatedAt: createdAt,
              },
      });
    }
    for (const item of entry.messaging ?? []) {
      const messaging = metaMessagingEventSchema.safeParse(item);
      if (!messaging.success) continue;
      const event = mapMetaMessagingEvent("facebook", entry.id, messaging.data);
      if (event) events.push(event);
    }
  }
  return events;
}

/** Subscribes the app to the Page's webhook fields. Call once after connecting (needs `pages_manage_metadata`). */
export async function subscribeFacebookPageWebhooks(ctx: AdapterContext): Promise<void> {
  await facebookCall(
    {
      method: "POST",
      path: `/${ctx.externalAccountId}/subscribed_apps`,
      pathTemplate: "/{page-id}/subscribed_apps",
      accessToken: ctx.accessToken,
      form: { subscribed_fields: FACEBOOK_WEBHOOK_FIELDS.join(",") },
      now: ctx.now,
    },
    metaSuccessSchema,
  );
}

/** Removes the subscription. Call when the Page is disconnected. */
export async function unsubscribeFacebookPageWebhooks(ctx: AdapterContext): Promise<void> {
  await facebookCall(
    {
      method: "DELETE",
      path: `/${ctx.externalAccountId}/subscribed_apps`,
      pathTemplate: "/{page-id}/subscribed_apps",
      accessToken: ctx.accessToken,
      now: ctx.now,
    },
    metaSuccessSchema,
  );
}
