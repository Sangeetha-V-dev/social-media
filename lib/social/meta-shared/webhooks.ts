import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

import { z } from "zod";

import { parseDate } from "../parse";
import type { MessageType, NormalisedAttachment, NormalisedEvent } from "../types";

/**
 * Meta webhook helpers (docs/SECURITY_ARCHITECTURE.md section 11).
 * Source: https://developers.facebook.com/docs/graph-api/webhooks/getting-started and
 * https://developers.facebook.com/docs/messenger-platform/webhooks (checked 2026-11-29).
 */

function safeEqualHex(expectedHex: string, receivedHex: string): boolean {
  if (!/^[0-9a-f]+$/i.test(receivedHex) || receivedHex.length !== expectedHex.length) return false;
  return timingSafeEqual(Buffer.from(expectedHex, "hex"), Buffer.from(receivedHex.toLowerCase(), "hex"));
}

/**
 * `X-Hub-Signature-256: sha256=<lower-case hex HMAC-SHA256(raw body, app secret)>`.
 * The HMAC is computed over the bytes exactly as received (Meta signs the escaped-unicode
 * form it sent): never over re-serialised JSON.
 */
export function verifyMetaSignature(rawBody: string, signatureHeader: string | null, appSecret: string): boolean {
  if (!signatureHeader || !appSecret) return false;
  const [scheme, received] = signatureHeader.trim().split("=");
  if (scheme !== "sha256" || !received) return false;
  const expected = createHmac("sha256", appSecret).update(rawBody, "utf8").digest("hex");
  return safeEqualHex(expected, received);
}

/** Constant-time comparison of two secrets of any length. */
export function safeEqualText(a: string, b: string): boolean {
  const key = "social-webhook-compare";
  const left = createHmac("sha256", key).update(a, "utf8").digest();
  const right = createHmac("sha256", key).update(b, "utf8").digest();
  return timingSafeEqual(left, right);
}

/**
 * Subscription handshake: `hub.mode=subscribe`, `hub.verify_token`, `hub.challenge`.
 * Returns the challenge to echo as the response body, or null to answer 403.
 */
export function verifyMetaChallenge(params: URLSearchParams, verifyToken: string | undefined): string | null {
  const challenge = params.get("hub.challenge");
  const token = params.get("hub.verify_token");
  if (!verifyToken || params.get("hub.mode") !== "subscribe" || !challenge || !token) return null;
  return safeEqualText(token, verifyToken) ? challenge : null;
}

const signedRequestPayloadSchema = z.object({
  algorithm: z.string(),
  user_id: z.string().min(1),
  issued_at: z.number().optional(),
  expires: z.number().optional(),
});

/**
 * Data deletion callback: `signed_request` = `<base64url signature>.<base64url JSON payload>`,
 * signature = HMAC-SHA256 of the ENCODED payload part with the app secret.
 * Source: https://developers.facebook.com/docs/development/create-an-app/app-dashboard/data-deletion-callback
 * Returns the app-scoped user id, or null when the request is not authentic.
 */
export function parseMetaSignedRequest(signedRequest: string, appSecret: string): { userId: string } | null {
  const [encodedSignature, encodedPayload, ...rest] = signedRequest.split(".");
  if (!encodedSignature || !encodedPayload || rest.length > 0 || !appSecret) return null;
  const expected = createHmac("sha256", appSecret).update(encodedPayload, "utf8").digest();
  const received = Buffer.from(encodedSignature, "base64url");
  if (received.length !== expected.length || !timingSafeEqual(expected, received)) return null;
  try {
    const payload = signedRequestPayloadSchema.parse(
      JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8")),
    );
    if (payload.algorithm.toUpperCase() !== "HMAC-SHA256") return null;
    return { userId: payload.user_id };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Messaging events (same shape for Messenger and Instagram)
// ---------------------------------------------------------------------------

export const metaMessagingEventSchema = z.object({
  sender: z.object({ id: z.string() }),
  recipient: z.object({ id: z.string() }),
  timestamp: z.number().optional(),
  message: z
    .object({
      mid: z.string(),
      text: z.string().optional(),
      is_echo: z.boolean().optional(),
      is_deleted: z.boolean().optional(),
      attachments: z
        .array(z.object({ type: z.string().optional(), payload: z.object({ url: z.string().optional() }).optional() }))
        .optional(),
    })
    .optional(),
});

const ATTACHMENT_TYPES: Readonly<Record<string, MessageType>> = {
  image: "image",
  video: "video",
  audio: "audio",
  file: "file",
};

export function mapMetaAttachments(
  attachments: ReadonlyArray<{ type?: string; payload?: { url?: string } }> | undefined,
): NormalisedAttachment[] {
  return (attachments ?? []).map((attachment) => ({
    type: ATTACHMENT_TYPES[attachment.type ?? ""] ?? "file",
    url: attachment.payload?.url ?? null,
  }));
}

/**
 * One `entry[].messaging[]` item → a message event. `accountId` is `entry[].id` (the Page or
 * the Instagram professional account). Events without a message (reads, postbacks) give null.
 */
export function mapMetaMessagingEvent(
  platform: "facebook" | "instagram",
  accountId: string,
  event: z.infer<typeof metaMessagingEventSchema>,
): NormalisedEvent | null {
  const message = event.message;
  if (!message || message.is_deleted) return null;
  const outbound = message.is_echo === true || event.sender.id === accountId;
  const attachments = mapMetaAttachments(message.attachments);
  const occurredAt = event.timestamp === undefined ? null : parseDate(event.timestamp);
  return {
    type: "message",
    action: outbound ? "echo" : "received",
    externalAccountId: accountId,
    dedupeKey: `${platform}:message:${message.mid}`,
    externalConversationId: null,
    participantExternalId: outbound ? event.recipient.id : event.sender.id,
    occurredAt,
    message: {
      externalMessageId: message.mid,
      direction: outbound ? "outbound" : "inbound",
      messageType: message.text ? "text" : (attachments[0]?.type ?? "text"),
      body: message.text ?? null,
      attachments,
      senderExternalId: event.sender.id,
      platformCreatedAt: occurredAt ?? new Date(0),
    },
  };
}
