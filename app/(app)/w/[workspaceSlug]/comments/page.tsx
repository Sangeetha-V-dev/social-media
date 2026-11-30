import { MessageSquare } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { PageHeader } from "@/components/shared/page-header";
import { buttonVariants } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { AiReplySuggestion } from "@/features/ai-replies/components/ai-reply-suggestion";
import { ApprovalQueue } from "@/features/ai-replies/components/approval-queue";
import { getReplyAiStatus, getSuggestionFor, listPendingSuggestions } from "@/features/ai-replies/queries";
import { CommentFiltersBar } from "@/features/comments/components/comment-filters";
import { CommentList } from "@/features/comments/components/comment-list";
import { CommentReplyDrawer } from "@/features/comments/components/comment-reply-drawer";
import { getCommentThread, listCommentAccounts, listComments } from "@/features/comments/queries";
import { commentSearchParamsSchema, toCommentFilters, type CommentSearchParams } from "@/features/comments/schemas";
import { EngagementLive } from "@/features/engagement/components/engagement-live";
import { getEngagementPermissions, listAssignees } from "@/features/engagement/queries";
import { routes } from "@/lib/constants/routes";
import { can } from "@/lib/dal/permissions";
import { requireWorkspacePermission } from "@/lib/dal/workspace";

export const metadata: Metadata = { title: "Comments" };

/** The list address for the current filters, optionally with an open comment. */
function listHref(workspaceSlug: string, query: CommentSearchParams, extra: { comment?: string; cursor?: string }) {
  return routes.workspace(workspaceSlug).comments({
    account: query.account,
    sentiment: query.sentiment,
    status: query.status,
    cursor: extra.cursor,
    comment: extra.comment,
  });
}

/** Loads one thread for the drawer. In its own Suspense boundary so the list shows first. */
async function CommentDrawer({
  workspaceSlug,
  commentId,
  query,
}: {
  workspaceSlug: string;
  commentId: string;
  query: CommentSearchParams;
}) {
  const [thread, permissions, assignees, ai] = await Promise.all([
    getCommentThread(workspaceSlug, commentId),
    getEngagementPermissions(workspaceSlug),
    listAssignees(workspaceSlug),
    // Null for a role that may not use AI: the drawer then has no "Suggest reply".
    getReplyAiStatus(workspaceSlug),
  ]);
  // The comment was deleted, or the link belongs to another workspace: show the list only.
  if (!thread) return null;
  const waiting = ai ? await getSuggestionFor(workspaceSlug, { type: "comment", id: thread.selectedId }) : null;

  return (
    <CommentReplyDrawer
      key={thread.selectedId}
      workspaceSlug={workspaceSlug}
      thread={thread}
      permissions={permissions}
      assignees={assignees}
      closeHref={listHref(workspaceSlug, query, { cursor: query.cursor })}
      now={new Date().toISOString()}
      aiSuggestionSlot={
        ai ? (
          <AiReplySuggestion
            workspaceSlug={workspaceSlug}
            ai={ai}
            // The reply permission and the approval permission belong to the same roles.
            canApprove={permissions.canReply}
            initial={waiting}
          />
        ) : undefined
      }
    />
  );
}

/** AI reply drafts that wait for a reviewer. Rendered for roles that may approve them. */
async function AiApprovalQueue({ workspaceSlug }: { workspaceSlug: string }) {
  const [items, ai] = await Promise.all([listPendingSuggestions(workspaceSlug), getReplyAiStatus(workspaceSlug)]);
  return <ApprovalQueue workspaceSlug={workspaceSlug} items={items} canApprove synthetic={ai?.synthetic ?? false} />;
}

export default async function CommentsPage({
  params,
  searchParams,
}: PageProps<"/w/[workspaceSlug]/comments">) {
  const { workspaceSlug } = await params;
  // Not-found for non-members and for roles without the section's permission.
  const { workspace, role } = await requireWorkspacePermission(workspaceSlug, "engagement.read");

  // Search params are untrusted: anything invalid is dropped, never an error page.
  const query = commentSearchParamsSchema.parse(await searchParams);
  const filters = toCommentFilters(query);

  const [list, accounts] = await Promise.all([
    listComments(workspace.slug, filters, query.cursor),
    listCommentAccounts(workspace.slug),
  ]);
  const now = new Date();
  const filtered = Boolean(query.account || query.sentiment || query.status);
  const workspaceRoutes = routes.workspace(workspace.slug);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Comments"
        description={
          can(role, "engagement.reply")
            ? "Read and answer comments on your posts from every connected account."
            : "Comments on your posts from every connected account. Your role can read them but not reply."
        }
        className="pb-0"
      />

      {can(role, "engagement.approve_ai_reply") ? (
        <Suspense fallback={null}>
          <AiApprovalQueue workspaceSlug={workspace.slug} />
        </Suspense>
      ) : null}

      <CommentFiltersBar workspaceSlug={workspace.slug} accounts={accounts} filters={filters} />

      {list.count === 0 ? (
        filtered || query.cursor ? (
          <EmptyState
            icon={<MessageSquare />}
            title="No comments match these filters"
            description="Try another account, sentiment or status, or clear the filters to see every open comment."
            action={
              <Link href={workspaceRoutes.comments()} className={buttonVariants({ variant: "secondary" })}>
                Clear filters
              </Link>
            }
          />
        ) : accounts.length === 0 ? (
          <EmptyState
            icon={<MessageSquare />}
            title="No comments yet"
            description="Connect a social account first. Comments on its posts then appear here."
            action={
              can(role, "accounts.connect") ? (
                <Link href={workspaceRoutes.accounts()} className={buttonVariants({ variant: "primary" })}>
                  Connect an account
                </Link>
              ) : undefined
            }
          />
        ) : (
          <EmptyState
            icon={<MessageSquare />}
            title="No comments yet"
            description="New comments on the posts of your connected accounts appear here within a few minutes."
          />
        )
      ) : (
        <>
          <CommentList
            groups={list.groups}
            selectedId={query.comment}
            commentHref={(commentId) => listHref(workspace.slug, query, { comment: commentId, cursor: query.cursor })}
            now={now}
          />
          <nav aria-label="Comment pages" className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-muted">
              {list.count === 1 ? "Showing 1 comment" : `Showing ${list.count} comments`}, newest first
            </p>
            <div className="flex items-center gap-2">
              {query.cursor ? (
                <Link
                  href={listHref(workspace.slug, query, {})}
                  className={buttonVariants({ variant: "secondary", size: "sm" })}
                >
                  Back to newest
                </Link>
              ) : null}
              {list.nextCursor ? (
                <Link
                  href={listHref(workspace.slug, query, { cursor: list.nextCursor })}
                  rel="next"
                  className={buttonVariants({ variant: "secondary", size: "sm" })}
                >
                  Older comments
                </Link>
              ) : null}
            </div>
          </nav>
        </>
      )}

      {query.comment ? (
        <Suspense fallback={null}>
          <CommentDrawer workspaceSlug={workspace.slug} commentId={query.comment} query={query} />
        </Suspense>
      ) : null}

      <EngagementLive workspaceId={workspace.id} events={["comment.created"]} />
    </div>
  );
}
