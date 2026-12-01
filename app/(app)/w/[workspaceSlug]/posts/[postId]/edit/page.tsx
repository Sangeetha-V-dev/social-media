import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";

import { PageHeader } from "@/components/shared/page-header";
import { ComposerAssistantSlot } from "@/features/ai-studio/components/composer-assistant-slot";
import { PostComposer } from "@/features/posts/components/composer";
import { canEditPostNow } from "@/features/posts/permissions";
import { getPost, listComposerTargets } from "@/features/posts/queries";
import { ScheduleControls } from "@/features/scheduler/components/schedule-controls";
import { routes } from "@/lib/constants/routes";
import { can, mustSubmitForApproval } from "@/lib/dal/permissions";
import { requireWorkspacePermission } from "@/lib/dal/workspace";
import { uuidSchema } from "@/lib/validations/common";

export const metadata: Metadata = { title: "Edit post" };

/**
 * The composer for an existing post. A post the caller may not edit (someone else's draft for
 * a contributor, a published post for anyone) opens its read-only page instead; the Server
 * Actions refuse the edit in any case.
 */
export default async function EditPostPage({ params }: PageProps<"/w/[workspaceSlug]/posts/[postId]/edit">) {
  const { workspaceSlug, postId } = await params;
  // Not-found for non-members and for roles that cannot write posts (viewers).
  const ctx = await requireWorkspacePermission(workspaceSlug, "posts.create");

  const id = uuidSchema.safeParse(postId);
  if (!id.success) notFound();
  const [post, connected] = await Promise.all([getPost(workspaceSlug, id.data), listComposerTargets(workspaceSlug)]);
  if (!post) notFound();

  const workspaceRoutes = routes.workspace(ctx.workspace.slug);
  if (!canEditPostNow(ctx.role, { status: post.status, isOwn: post.isOwn })) {
    redirect(workspaceRoutes.post(post.id));
  }

  // The accounts the post already uses stay selectable even when they were disconnected since.
  const known = new Set(connected.map((target) => target.accountId));
  const targets = [
    ...connected,
    ...post.variants.flatMap((variant) => (variant.account && !known.has(variant.accountId) ? [variant.account] : [])),
  ];

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Edit post"
        description="Change the text, the accounts and the media. Each account can have its own version."
        className="pb-0"
      />
      <PostComposer
        workspaceSlug={ctx.workspace.slug}
        targets={targets}
        post={post}
        canUpload={can(ctx.role, "media.upload")}
        canApprove={can(ctx.role, "posts.approve")}
        canSchedule={can(ctx.role, "posts.schedule")}
        showSubmit={mustSubmitForApproval(ctx.role) || ctx.workspace.approvalRequired}
        assistantSlot={<ComposerAssistantSlot workspaceSlug={ctx.workspace.slug} />}
        schedulingSlot={
          <ScheduleControls
            timeZone={ctx.workspace.timezone}
            approvalRequired={ctx.workspace.approvalRequired}
            scheduledAt={post.scheduledAt}
          />
        }
      />
    </div>
  );
}
