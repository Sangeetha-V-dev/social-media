import "server-only";

import { z } from "zod";

import { SocialApiError, notSupportedError } from "../errors";
import { parseDate } from "../parse";
import type {
  AdapterContext,
  ExternalRef,
  NormalisedConversation,
  NormalisedMessage,
  Page,
  SendMessageInput,
  SyncCursor,
} from "../types";

import { metaNextCursor, metaPagingSchema, metaRequest } from "./graph";
import { mapMetaAttachments } from "./webhooks";

/**
 * Conversations API and Send API, identical for Messenger (graph.facebook.com) and Instagram
 * Login (graph.instagram.com). Checked 2026-11-29:
 * https://developers.facebook.com/docs/messenger-platform/conversations
 * https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/conversations-api
 *
 * Documented behaviour this code follows:
 * - Listing a conversation's `messages` returns only `id` and `created_time`; the text comes
 *   from one call per message, and only the 20 most recent messages have details.
 * - Replies are allowed for 24 hours after the person's last message.
 *
 * NOT implemented: the 7-day human-agent extension. Its request format (`tag` value) could not
 * be confirmed on an official page on 2026-11-29 (UNVERIFIED), and it needs App Review.
 */

export const META_REPLY_WINDOW_HOURS = 24;
/** Message details fetched per conversation in one sync. The platform keeps details for 20. */
const MESSAGES_PER_CONVERSATION = 5;
const DEFAULT_CONVERSATION_LIMIT = 10;

export type MetaMessagingConfig = {
  platform: "facebook" | "instagram";
  /** `https://graph.facebook.com/v27.0` or `https://graph.instagram.com/v27.0`. */
  baseUrl: string;
  conversationPlatform: "messenger" | "instagram";
  /** Text limit and how it is measured. */
  maxText: { limit: number; unit: "characters" | "bytes" };
};

const conversationListSchema = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      updated_time: z.string().optional(),
      participants: z
        .object({
          data: z.array(
            z.object({ id: z.string(), name: z.string().optional(), username: z.string().optional() }),
          ),
        })
        .optional(),
      messages: z
        .object({ data: z.array(z.object({ id: z.string(), created_time: z.string().optional() })) })
        .optional(),
    }),
  ),
  paging: metaPagingSchema,
});

const messageSchema = z.object({
  id: z.string(),
  created_time: z.string(),
  from: z.object({ id: z.string(), name: z.string().optional(), username: z.string().optional() }).optional(),
  message: z.string().optional(),
  attachments: z
    .object({
      data: z.array(
        z.object({
          mime_type: z.string().optional(),
          file_url: z.string().optional(),
          image_data: z.object({ url: z.string().optional() }).optional(),
          video_data: z.object({ url: z.string().optional() }).optional(),
        }),
      ),
    })
    .optional(),
});

function mapMessage(accountId: string, raw: z.infer<typeof messageSchema>): NormalisedMessage | null {
  const createdAt = parseDate(raw.created_time);
  if (!createdAt) return null;
  const attachments = mapMetaAttachments(
    raw.attachments?.data.map((item) => ({
      type: item.image_data ? "image" : item.video_data ? "video" : "file",
      payload: { url: item.image_data?.url ?? item.video_data?.url ?? item.file_url },
    })),
  );
  const outbound = raw.from?.id === accountId;
  return {
    externalMessageId: raw.id,
    direction: outbound ? "outbound" : "inbound",
    messageType: raw.message ? "text" : (attachments[0]?.type ?? "text"),
    body: raw.message ?? null,
    attachments,
    senderExternalId: raw.from?.id ?? null,
    platformCreatedAt: createdAt,
  };
}

export async function fetchMetaConversations(
  config: MetaMessagingConfig,
  ctx: AdapterContext,
  cursor: SyncCursor,
): Promise<Page<NormalisedConversation>> {
  const accountId = ctx.externalAccountId;
  const { data: list } = await metaRequest(
    {
      platform: config.platform,
      method: "GET",
      url: `${config.baseUrl}/${accountId}/conversations`,
      pathTemplate: "/{account-id}/conversations",
      query: {
        platform: config.conversationPlatform,
        fields: "id,updated_time,participants,messages",
        limit: cursor.limit ?? DEFAULT_CONVERSATION_LIMIT,
        after: cursor.cursor,
      },
      accessToken: ctx.accessToken,
      now: ctx.now,
    },
    conversationListSchema,
  );

  const items: NormalisedConversation[] = [];
  let reachedOld = false;
  for (const conversation of list.data) {
    const updatedAt = parseDate(conversation.updated_time);
    // Conversations come most recently updated first: stop at the first one already synced.
    if (cursor.since && updatedAt && updatedAt.getTime() <= cursor.since.getTime()) {
      reachedOld = true;
      break;
    }
    const wanted = (conversation.messages?.data ?? [])
      .filter((message) => {
        const createdAt = parseDate(message.created_time);
        return !cursor.since || !createdAt || createdAt.getTime() > cursor.since.getTime();
      })
      .slice(0, MESSAGES_PER_CONVERSATION);

    const messages: NormalisedMessage[] = [];
    for (const reference of wanted) {
      const { data: raw } = await metaRequest(
        {
          platform: config.platform,
          method: "GET",
          url: `${config.baseUrl}/${reference.id}`,
          pathTemplate: "/{message-id}",
          query: { fields: "id,created_time,from,to,message,attachments" },
          accessToken: ctx.accessToken,
          now: ctx.now,
        },
        messageSchema,
      );
      const mapped = mapMessage(accountId, raw);
      if (mapped) messages.push(mapped);
    }

    const participant = conversation.participants?.data.find((person) => person.id !== accountId) ?? null;
    items.push({
      externalConversationId: conversation.id,
      participantExternalId: participant?.id ?? null,
      participantName: participant?.name ?? participant?.username ?? null,
      participantAvatarUrl: null,
      lastMessageAt: updatedAt,
      messages,
    });
  }

  return { items, nextCursor: reachedOld ? null : metaNextCursor(list.paging) };
}

const sendResponseSchema = z.object({ recipient_id: z.string().optional(), message_id: z.string().min(1) });

/** Why a message cannot be sent, or null when it can. Checked before anything is sent. */
export function checkMetaMessage(
  config: MetaMessagingConfig,
  input: SendMessageInput,
  now: Date,
): SocialApiError | null {
  const size = config.maxText.unit === "bytes" ? Buffer.byteLength(input.text, "utf8") : [...input.text].length;
  if (input.text.trim().length === 0 || size > config.maxText.limit) {
    return new SocialApiError({
      category: "validation",
      platform: config.platform,
      code: input.text.trim().length === 0 ? "message_empty" : "message_too_long",
      message:
        input.text.trim().length === 0
          ? "The message is empty."
          : `The message is longer than ${config.maxText.limit} ${config.maxText.unit}.`,
    });
  }
  const windowMs = META_REPLY_WINDOW_HOURS * 3_600_000;
  if (!input.lastInboundAt || now.getTime() - input.lastInboundAt.getTime() >= windowMs) {
    if (input.humanAgent) return notSupportedError(config.platform, "replies after the 24-hour window (human-agent tag)");
    return new SocialApiError({
      category: "validation",
      platform: config.platform,
      code: "outside_reply_window",
      message: `${config.platform} allows a reply only within ${META_REPLY_WINDOW_HOURS} hours of the person's last message.`,
    });
  }
  return null;
}

export async function sendMetaMessage(
  config: MetaMessagingConfig,
  ctx: AdapterContext,
  input: SendMessageInput,
): Promise<ExternalRef> {
  const refusal = checkMetaMessage(config, input, ctx.now?.() ?? new Date());
  if (refusal) throw refusal;
  const { data } = await metaRequest(
    {
      platform: config.platform,
      method: "POST",
      url: `${config.baseUrl}/${ctx.externalAccountId}/messages`,
      pathTemplate: "/{account-id}/messages",
      body: {
        type: "json",
        value: {
          recipient: { id: input.recipientExternalId },
          // `messaging_type` belongs to the Messenger Send API; the Instagram samples omit it.
          ...(config.platform === "facebook" ? { messaging_type: "RESPONSE" } : {}),
          message: { text: input.text },
        },
      },
      accessToken: ctx.accessToken,
      commit: true,
      now: ctx.now,
    },
    sendResponseSchema,
  );
  return { externalId: data.message_id, url: null };
}
