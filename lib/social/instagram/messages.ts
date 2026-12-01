import "server-only";

import { fetchMetaConversations, sendMetaMessage, type MetaMessagingConfig } from "../meta-shared/messaging";
import type { AdapterContext, ExternalRef, NormalisedConversation, Page, SendMessageInput, SyncCursor } from "../types";

import { instagramGraphBase } from "./client";
import { INSTAGRAM_LIMITS } from "./constants";

/**
 * Instagram direct messages (needs `instagram_business_manage_messages`, App Review).
 * The person must write first; replies are allowed for 24 hours; text is at most 1,000 bytes.
 * See meta-shared/messaging.ts for what is and is not built.
 */

function config(): MetaMessagingConfig {
  return {
    platform: "instagram",
    baseUrl: instagramGraphBase(),
    conversationPlatform: "instagram",
    maxText: { limit: INSTAGRAM_LIMITS.maxMessageBytes, unit: "bytes" },
  };
}

export function fetchInstagramConversations(
  ctx: AdapterContext,
  cursor: SyncCursor,
): Promise<Page<NormalisedConversation>> {
  return fetchMetaConversations(config(), ctx, cursor);
}

export function sendInstagramMessage(ctx: AdapterContext, input: SendMessageInput): Promise<ExternalRef> {
  return sendMetaMessage(config(), ctx, input);
}
