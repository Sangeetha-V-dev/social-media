import "server-only";

import { ingestMessage, type IngestAccount } from "@/features/engagement/ingest";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Server-side write for `sendMessageAction`. `messages` rows can be inserted only with the
 * secret key, so this runs after the action has checked the session, the membership, the
 * permission, the input and the reply window, and after the platform accepted the message.
 */

export type RecordSentMessageInput = {
  /** Read from the database under Row Level Security by the action. */
  account: IngestAccount;
  conversationId: string;
  /** The id the platform gave the message. */
  externalMessageId: string;
  text: string;
  userId: string;
  now: Date;
};

/**
 * Stores a message the platform has accepted and updates the conversation's last message.
 * When the platform's echo webhook arrived first, the existing row gets the sender instead.
 */
export async function recordSentMessage(input: RecordSentMessageInput): Promise<{ id: string }> {
  const stored = await ingestMessage(
    createAdminClient(),
    input.account,
    input.conversationId,
    {
      externalMessageId: input.externalMessageId,
      direction: "outbound",
      messageType: "text",
      body: input.text,
      attachments: [],
      senderExternalId: input.account.externalAccountId,
      platformCreatedAt: input.now,
    },
    { sentBy: input.userId, senderType: "member" },
  );
  return { id: stored.id };
}
