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
import type { AdapterContext, NormalisedEvent } from "../types";

import { instagramCall } from "./client";
import { INSTAGRAM_WEBHOOK_FIELDS } from "./constants";

/**
 * Instagram webhooks for Instagram Login apps: `comments` and `messages`.
 * https://developers.facebook.com/docs/instagram-platform/webhooks (checked 2026-11-29)
 * Requirements: the app is Live, `comments` needs Advanced Access, the account is public.
 *
 * UNVERIFIED: the page says the signature uses "your app's App Secret" without saying whether
 * that is the Instagram app secret or the Meta app secret. A signature made with either
 * configured secret is accepted; both are secrets only this app and Meta hold.
 */

export function verifyInstagramWebhook(rawBody: string, headers: Headers): boolean {
  const signature = headers.get("x-hub-signature-256");
  const secrets = [env.INSTAGRAM_APP_SECRET, env.META_APP_SECRET].filter(
    (secret): secret is string => typeof secret === "string" && secret.length > 0,
  );
  // Check every secret (no early exit) so timing does not reveal which one matched.
  let valid = false;
  for (const secret of secrets) {
    if (verifyMetaSignature(rawBody, signature, secret)) valid = true;
  }
  return valid;
}

export function verifyInstagramWebhookChallenge(params: URLSearchParams): string | null {
  return verifyMetaChallenge(params, env.META_WEBHOOK_VERIFY_TOKEN);
}

const commentValueSchema = z.object({
  id: z.string(),
  text: z.string().optional(),
  from: z.object({ id: z.string(), username: z.string().optional() }).optional(),
  media: z.object({ id: z.string() }).optional(),
  parent_id: z.string().optional(),
});

const payloadSchema = z.object({
  object: z.string(),
  entry: z.array(
    z.object({
      id: z.string(),
      time: z.number().optional(),
      // The Instagram Login sample puts `field`/`value` on the entry; the Facebook Login
      // sample nests them in `changes[]`. Both are accepted.
      field: z.string().optional(),
      value: z.unknown().optional(),
      changes: z.array(z.object({ field: z.string(), value: z.unknown() })).optional(),
      messaging: z.array(z.unknown()).optional(),
    }),
  ),
});

/** Parses a verified body. Unknown fields and malformed items are skipped, never thrown. */
export function parseInstagramWebhook(rawBody: string): NormalisedEvent[] {
  let json: unknown;
  try {
    json = JSON.parse(rawBody);
  } catch {
    return [];
  }
  const payload = payloadSchema.safeParse(json);
  if (!payload.success || payload.data.object !== "instagram") return [];

  const events: NormalisedEvent[] = [];
  for (const entry of payload.data.entry) {
    const changes = [...(entry.changes ?? []), ...(entry.field ? [{ field: entry.field, value: entry.value }] : [])];
    // `entry.time` is in seconds in the documented samples; tolerate milliseconds too.
    const occurredAt =
      entry.time === undefined ? null : new Date(entry.time > 100_000_000_000 ? entry.time : entry.time * 1000);
    for (const change of changes) {
      if (change.field !== "comments") continue;
      const value = commentValueSchema.safeParse(change.value);
      if (!value.success || !value.data.media) continue;
      events.push({
        type: "comment",
        action: "created",
        externalAccountId: entry.id,
        dedupeKey: `instagram:comment:${value.data.id}:created`,
        externalCommentId: value.data.id,
        occurredAt,
        comment: {
          externalCommentId: value.data.id,
          externalPostId: value.data.media.id,
          externalParentId: value.data.parent_id ?? null,
          authorExternalId: value.data.from?.id ?? null,
          authorName: value.data.from?.username ?? null,
          authorAvatarUrl: null,
          body: value.data.text ?? "",
          isHidden: false,
          isOwn: value.data.from?.id === entry.id,
          // The payload carries no comment time; the delivery time is the best available.
          platformCreatedAt: occurredAt ?? new Date(0),
        },
      });
    }
    for (const item of entry.messaging ?? []) {
      const messaging = metaMessagingEventSchema.safeParse(item);
      if (!messaging.success) continue;
      const event = mapMetaMessagingEvent("instagram", entry.id, messaging.data);
      if (event) events.push(event);
    }
  }
  return events;
}

/** Subscribes the app to the account's webhook fields. Call once after connecting. */
export async function subscribeInstagramWebhooks(ctx: AdapterContext): Promise<void> {
  await instagramCall(
    {
      method: "POST",
      path: `/${ctx.externalAccountId}/subscribed_apps`,
      pathTemplate: "/{ig-id}/subscribed_apps",
      accessToken: ctx.accessToken,
      query: { subscribed_fields: INSTAGRAM_WEBHOOK_FIELDS.join(",") },
      now: ctx.now,
    },
    metaSuccessSchema,
  );
}
