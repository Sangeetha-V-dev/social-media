import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { AiReplySuggestion } from "@/features/ai-replies/components/ai-reply-suggestion";
import { getReplyAiStatus, getSuggestionFor } from "@/features/ai-replies/queries";
import { EngagementLive } from "@/features/engagement/components/engagement-live";
import { getEngagementPermissions, listAssignees } from "@/features/engagement/queries";
import { MarkConversationRead } from "@/features/inbox/components/conversation-controls";
import { ConversationList } from "@/features/inbox/components/conversation-list";
import { ContactPanel, InboxPanes, MessageThread } from "@/features/inbox/components/conversation-panes";
import { getConversation, listConversations } from "@/features/inbox/queries";
import { routes } from "@/lib/constants/routes";
import { requireWorkspacePermission } from "@/lib/dal/workspace";

export const metadata: Metadata = { title: "Conversation" };

export default async function ConversationPage({
  params,
}: PageProps<"/w/[workspaceSlug]/inbox/[conversationId]">) {
  const { workspaceSlug, conversationId } = await params;
  // Not-found for non-members and for roles without the section's permission.
  const { workspace } = await requireWorkspacePermission(workspaceSlug, "engagement.read");

  // Null for an id that is not a UUID or belongs to another workspace.
  const conversation = await getConversation(workspace.slug, conversationId);
  if (!conversation) notFound();

  const [list, permissions, assignees, ai] = await Promise.all([
    // The list pane shows the conversations that share this one's status.
    listConversations(workspace.slug, { status: conversation.status }),
    getEngagementPermissions(workspace.slug),
    listAssignees(workspace.slug),
    // Null for a role that may not use AI: the reply box then has no "Suggest reply".
    getReplyAiStatus(workspace.slug),
  ]);
  const waiting = ai ? await getSuggestionFor(workspace.slug, { type: "conversation", id: conversation.id }) : null;
  const workspaceRoutes = routes.workspace(workspace.slug);
  const now = new Date();
  const backHref = workspaceRoutes.inbox({ status: conversation.status === "open" ? undefined : conversation.status });

  return (
    <div className="flex flex-col gap-6">
      <h1 className="sr-only">Inbox</h1>

      <InboxPanes>
        <ConversationList
          items={list.items}
          status={conversation.status}
          selectedId={conversation.id}
          statusHref={(next) => workspaceRoutes.inbox({ status: next === "open" ? undefined : next })}
          conversationHref={(id) => workspaceRoutes.conversation(id)}
          olderHref={
            list.nextCursor
              ? workspaceRoutes.inbox({
                  status: conversation.status === "open" ? undefined : conversation.status,
                  cursor: list.nextCursor,
                })
              : null
          }
          now={now}
          // Below lg the list is its own page (/inbox).
          className="hidden lg:flex"
        />
        <MessageThread
          workspaceSlug={workspace.slug}
          conversation={conversation}
          permissions={permissions}
          backHref={backHref}
          now={now.toISOString()}
          aiSuggestionSlot={
            ai ? (
              <AiReplySuggestion
                key={conversation.id}
                workspaceSlug={workspace.slug}
                ai={ai}
                // The reply permission and the approval permission belong to the same roles.
                canApprove={permissions.canReply}
                initial={waiting}
              />
            ) : undefined
          }
        />
        <ContactPanel
          workspaceSlug={workspace.slug}
          conversation={conversation}
          permissions={permissions}
          assignees={assignees}
          now={now.toISOString()}
        />
      </InboxPanes>

      {permissions.canReply ? (
        <MarkConversationRead
          workspaceSlug={workspace.slug}
          conversationId={conversation.id}
          unreadCount={conversation.unreadCount}
        />
      ) : null}
      <EngagementLive workspaceId={workspace.id} events={["message.created", "conversation.updated"]} />
    </div>
  );
}
