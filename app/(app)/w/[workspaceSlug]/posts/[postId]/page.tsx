import { ArrowLeft } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { PageHeader } from "@/components/shared/page-header";
import { focusRing } from "@/components/ui/styles";
import { PostActions } from "@/features/posts/components/post-actions";
import { PostDetail } from "@/features/posts/components/post-detail";
import { getPostPermissions } from "@/features/posts/permissions";
import { getPost } from "@/features/posts/queries";
import { AttemptHistory } from "@/features/scheduler/components/attempt-history";
import { PostsLiveRefresh } from "@/features/scheduler/components/posts-live-refresh";
import { listPublishingAttempts } from "@/features/scheduler/queries";
import { routes } from "@/lib/constants/routes";
import { can, mustSubmitForApproval } from "@/lib/dal/permissions";
import { requireWorkspacePermission } from "@/lib/dal/workspace";
import { cn } from "@/lib/utils/cn";
import { uuidSchema } from "@/lib/validations/common";

export const metadata: Metadata = { title: "Post" };

/** One post: summary, and each target with its own status and result. Readable by every member. */
export default async function PostPage({ params }: PageProps<"/w/[workspaceSlug]/posts/[postId]">) {
  const { workspaceSlug, postId } = await params;
  const ctx = await requireWorkspacePermission(workspaceSlug, "workspace.read");

  const id = uuidSchema.safeParse(postId);
  if (!id.success) notFound();
  // Null for a post of another workspace too: the answer is the same on purpose.
  const post = await getPost(workspaceSlug, id.data);
  if (!post) notFound();
  const publishing = await listPublishingAttempts(workspaceSlug, post.id);

  const workspaceRoutes = routes.workspace(ctx.workspace.slug);
  const permissions = getPostPermissions(ctx.role, { status: post.status, isOwn: post.isOwn });

  return (
    <div className="flex flex-col gap-6">
      <Link
        href={workspaceRoutes.posts()}
        className={cn("inline-flex min-h-6 items-center gap-1 self-start rounded-xs text-sm text-muted hover:text-text", focusRing)}
      >
        <ArrowLeft aria-hidden="true" className="size-4" />
        All posts
      </Link>

      <PageHeader
        title={post.title ?? "Untitled post"}
        description={`Times are shown in ${ctx.workspace.timezone}.`}
        className="pb-0"
        actions={
          <PostActions
            workspaceSlug={ctx.workspace.slug}
            postId={post.id}
            updatedAt={post.updatedAt}
            permissions={permissions}
            showSubmit={mustSubmitForApproval(ctx.role) || ctx.workspace.approvalRequired}
          />
        }
      />

      <PostDetail post={post} timezone={ctx.workspace.timezone} />

      <AttemptHistory
        workspaceSlug={ctx.workspace.slug}
        timezone={ctx.workspace.timezone}
        variants={publishing}
        canPublish={can(ctx.role, "posts.publish")}
      />
      {/* Live status: the page re-reads its data when this post or one of its targets changes. */}
      <PostsLiveRefresh workspaceId={ctx.workspace.id} postId={post.id} />
    </div>
  );
}
