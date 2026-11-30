import "server-only";

import { metaGraphVersion } from "../meta-shared/graph";
import { fetchMetaConversations, sendMetaMessage, type MetaMessagingConfig } from "../meta-shared/messaging";
import type { AdapterContext, ExternalRef, NormalisedConversation, Page, SendMessageInput, SyncCursor } from "../types";

import { FACEBOOK_GRAPH_HOST, FACEBOOK_LIMITS } from "./constants";

/**
 * Messenger for a Page. Needs `pages_messaging` (App Review). The person must write first and
 * the Page can reply for 24 hours. See meta-shared/messaging.ts for what is and is not built.
 */

function config(): MetaMessagingConfig {
  return {
    platform: "facebook",
    baseUrl: `${FACEBOOK_GRAPH_HOST}/${metaGraphVersion()}`,
    conversationPlatform: "messenger",
    maxText: { limit: FACEBOOK_LIMITS.maxMessageLength, unit: "characters" },
  };
}

export function fetchFacebookConversations(
  ctx: AdapterContext,
  cursor: SyncCursor,
): Promise<Page<NormalisedConversation>> {
  return fetchMetaConversations(config(), ctx, cursor);
}

export function sendFacebookMessage(ctx: AdapterContext, input: SendMessageInput): Promise<ExternalRef> {
  return sendMetaMessage(config(), ctx, input);
}
