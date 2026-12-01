import type { Metadata } from "next";

import { PageHeader } from "@/components/shared/page-header";
import { EngagementLive } from "@/features/engagement/components/engagement-live";
import { ConversationList } from "@/features/inbox/components/conversation-list";
import { InboxPanes, NoConversationSelected } from "@/features/inbox/components/conversation-panes";
import { listConversations } from "@/features/inbox/queries";
import { inboxSearchParamsSchema, toConversationFilters } from "@/features/inbox/schemas";
import { routes } from "@/lib/constants/routes";
import { can } from "@/lib/dal/permissions";
import { requireWorkspacePermission } from "@/lib/dal/workspace";

export const metadata: Metadata = { title: "Inbox" };

export default async function InboxPage({
  params,
  searchParams,
}: PageProps<"/w/[workspaceSlug]/inbox">) {
  const { workspaceSlug } = await params;
  // Not-found for non-members and for roles without the section's permission.
  const { workspace, role } = await requireWorkspacePermission(workspaceSlug, "engagement.read");

  // Search params are untrusted: anything invalid is dropped, never an error page.
  const query = inboxSearchParamsSchema.parse(await searchParams);
  const status = query.status ?? "open";
  const list = await listConversations(workspace.slug, toConversationFilters(query), query.cursor);
  const workspaceRoutes = routes.workspace(workspace.slug);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Inbox"
        description={
          can(role, "engagement.reply")
            ? "Direct messages to your connected Facebook Pages and Instagram accounts. Other platforms do not offer messaging to this app."
            : "Direct messages to your connected Facebook Pages and Instagram accounts. Your role can read them but not reply."
        }
        className="pb-0"
      />

      <InboxPanes>
        <ConversationList
          items={list.items}
          status={status}
          statusHref={(next) =>
            workspaceRoutes.inbox({ status: next === "open" ? undefined : next, account: query.account })
          }
          conversationHref={(conversationId) => workspaceRoutes.conversation(conversationId)}
          olderHref={
            list.nextCursor
              ? workspaceRoutes.inbox({ status: query.status, account: query.account, cursor: list.nextCursor })
              : null
          }
          now={new Date()}
        />
        <NoConversationSelected />
      </InboxPanes>

      <EngagementLive workspaceId={workspace.id} events={["message.created", "conversation.updated"]} />
    </div>
  );
}
