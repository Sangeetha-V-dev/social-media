import type { Metadata } from "next";

import { PageHeader } from "@/components/shared/page-header";
import { ComposerAssistantSlot } from "@/features/ai-studio/components/composer-assistant-slot";
import { PostComposer } from "@/features/posts/components/composer";
import { getPost, listComposerTargets } from "@/features/posts/queries";
import { ScheduleControls } from "@/features/scheduler/components/schedule-controls";
import { can, mustSubmitForApproval } from "@/lib/dal/permissions";
import { requireWorkspacePermission } from "@/lib/dal/workspace";
import { uuidSchema } from "@/lib/validations/common";

export const metadata: Metadata = { title: "Create" };

/**
 * The composer for a new post. `?from=<postId>` starts from the content of an existing post
 * of this workspace (nothing is saved until the user saves).
 */
export default async function CreatePage({ params, searchParams }: PageProps<"/w/[workspaceSlug]/create">) {
  const { workspaceSlug } = await params;
  // Not-found for non-members and for roles without the section's permission.
  const ctx = await requireWorkspacePermission(workspaceSlug, "posts.create");
  const query = await searchParams;

  const fromValue = Array.isArray(query.from) ? query.from[0] : query.from;
  const from = uuidSchema.safeParse(fromValue);
  const [targets, source] = await Promise.all([
    listComposerTargets(workspaceSlug),
    from.success ? getPost(workspaceSlug, from.data) : null,
  ]);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Create post"
        description="Write once, then adapt the text for each account. Checks run while you type."
        className="pb-0"
      />
      <PostComposer
        workspaceSlug={ctx.workspace.slug}
        targets={targets}
        seed={
          source
            ? {
                title: source.title ? `Copy of ${source.title}`.slice(0, 200) : null,
                content: source.content,
                linkUrl: source.linkUrl,
                variants: source.variants,
                media: source.media,
              }
            : undefined
        }
        canUpload={can(ctx.role, "media.upload")}
        canApprove={can(ctx.role, "posts.approve")}
        canSchedule={can(ctx.role, "posts.schedule")}
        showSubmit={mustSubmitForApproval(ctx.role) || ctx.workspace.approvalRequired}
        assistantSlot={<ComposerAssistantSlot workspaceSlug={ctx.workspace.slug} />}
        schedulingSlot={
          <ScheduleControls timeZone={ctx.workspace.timezone} approvalRequired={ctx.workspace.approvalRequired} />
        }
      />
    </div>
  );
}
