import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

import { z } from "zod";

import { env } from "@/config/env";

import type { NormalisedEvent } from "../types";

/**
 * LinkedIn webhooks for Company Page social actions (checked 2026-11-29):
 * https://learn.microsoft.com/en-us/linkedin/shared/api-guide/webhook-validation
 * https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/organization-social-action-notifications
 *
 * Only for apps with an approved webhook use case (Community Management API, Standard tier;
 * push is disabled in the Development tier). Until then comments are polled.
 *
 * Signature (this differs from Meta): the header `X-LI-Signature` holds the bare lower-case
 * hex of HMAC-SHA256 over the string `"hmacsha256=" + <raw body>`, keyed with the client secret.
 */

function clientSecrets(): string[] {
  // The Company Pages app is a separate LinkedIn app with its own secret.
  return [env.LINKEDIN_PAGES_CLIENT_SECRET, env.LINKEDIN_CLIENT_SECRET].filter(
    (secret): secret is string => typeof secret === "string" && secret.length > 0,
  );
}

function hmacHex(secret: string, value: string): string {
  return createHmac("sha256", secret).update(value, "utf8").digest("hex");
}

export function verifyLinkedInWebhook(rawBody: string, headers: Headers): boolean {
  const received = headers.get("x-li-signature")?.trim().toLowerCase() ?? "";
  if (!/^[0-9a-f]{64}$/.test(received)) return false;
  const receivedBytes = Buffer.from(received, "hex");
  let valid = false;
  for (const secret of clientSecrets()) {
    const expected = Buffer.from(hmacHex(secret, `hmacsha256=${rawBody}`), "hex");
    if (timingSafeEqual(expected, receivedBytes)) valid = true;
  }
  return valid;
}

/**
 * Endpoint validation: LinkedIn sends `GET ?challengeCode=…` and expects, within 3 seconds,
 * `200` with this JSON. Returns null when no client secret is configured or the
 * code is not a plain token.
 *
 * The same secret signs deliveries as HMAC over `"hmacsha256=" + body`, so signing
 * an arbitrary caller-supplied string here would let anyone obtain a valid
 * delivery signature (`challengeCode=hmacsha256=<body>`). Only plain token
 * characters are signed, which can never form that prefix.
 */
const CHALLENGE_CODE_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export function buildLinkedInChallengeResponse(
  challengeCode: string,
): { challengeCode: string; challengeResponse: string } | null {
  const secret = clientSecrets()[0];
  if (!secret || !CHALLENGE_CODE_PATTERN.test(challengeCode)) return null;
  return { challengeCode, challengeResponse: hmacHex(secret, challengeCode) };
}

const notificationSchema = z.object({
  notificationId: z.union([z.number(), z.string()]),
  organizationalEntity: z.string(),
  action: z.string(),
  sourcePost: z.string().optional(),
  generatedActivity: z.string().optional(),
  lastModifiedAt: z.number().optional(),
  decoratedGeneratedActivity: z
    .object({
      comment: z
        .object({
          entity: z.string().optional(),
          owner: z.string().optional(),
          object: z.string().optional(),
          text: z.string().optional(),
        })
        .optional(),
    })
    .optional(),
});

const payloadSchema = z.object({
  type: z.string().optional(),
  notifications: z.array(z.unknown()),
});

const COMMENT_ACTIONS: Readonly<Record<string, "created" | "edited" | "deleted">> = {
  COMMENT: "created",
  ADMIN_COMMENT: "created",
  COMMENT_EDIT: "edited",
  COMMENT_DELETE: "deleted",
};

/** Parses a verified body. Likes, shares and mentions are ignored; malformed items are skipped. */
export function parseLinkedInWebhook(rawBody: string): NormalisedEvent[] {
  let json: unknown;
  try {
    json = JSON.parse(rawBody);
  } catch {
    return [];
  }
  const payload = payloadSchema.safeParse(json);
  if (!payload.success) return [];

  const events: NormalisedEvent[] = [];
  for (const item of payload.data.notifications) {
    const parsed = notificationSchema.safeParse(item);
    if (!parsed.success) continue;
    const notification = parsed.data;
    const action = COMMENT_ACTIONS[notification.action];
    const comment = notification.decoratedGeneratedActivity?.comment;
    const commentUrn = comment?.entity ?? notification.generatedActivity;
    if (!action || !commentUrn) continue;
    const occurredAt = notification.lastModifiedAt === undefined ? null : new Date(notification.lastModifiedAt);
    events.push({
      type: "comment",
      action,
      externalAccountId: notification.organizationalEntity,
      // The same notification id can arrive once per subscriber: the id alone is the key.
      dedupeKey: `linkedin:notification:${notification.notificationId}`,
      externalCommentId: commentUrn,
      occurredAt,
      comment:
        action === "deleted" || !notification.sourcePost || !occurredAt
          ? null
          : {
              externalCommentId: commentUrn,
              externalPostId: notification.sourcePost,
              externalParentId: null,
              authorExternalId: comment?.owner ?? null,
              authorName: null,
              authorAvatarUrl: null,
              body: comment?.text ?? "",
              isHidden: false,
              isOwn: notification.action === "ADMIN_COMMENT" || comment?.owner === notification.organizationalEntity,
              platformCreatedAt: occurredAt,
            },
    });
  }
  return events;
}
