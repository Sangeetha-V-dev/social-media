import type { Metadata } from "next";
import { Suspense } from "react";

import { PageHeader } from "@/components/shared/page-header";
import { AiStudio } from "@/features/ai-studio/components/ai-studio";
import { AiStudioSkeleton } from "@/features/ai-studio/components/ai-studio-skeleton";
import { getAiStatus, listAiPlatforms } from "@/features/ai-studio/queries";
import { isAiTool, type AiTool } from "@/features/ai-studio/types";
import { listComposerTargets } from "@/features/posts/queries";
import { can } from "@/lib/dal/permissions";
import { requireWorkspacePermission } from "@/lib/dal/workspace";

export const metadata: Metadata = { title: "AI Studio" };

/** The tools with the data they need. In its own Suspense boundary so the header shows first. */
async function Studio({ workspaceSlug, tool }: { workspaceSlug: string; tool: AiTool }) {
  const { workspace, role } = await requireWorkspacePermission(workspaceSlug, "ai.use");
  const canCreatePosts = can(role, "posts.create");
  const [status, targets] = await Promise.all([
    getAiStatus(workspace.slug),
    // Accounts are only needed for campaigns, which create draft posts.
    canCreatePosts ? listComposerTargets(workspace.slug) : [],
  ]);

  return (
    <AiStudio
      workspaceSlug={workspace.slug}
      tool={tool}
      status={status}
      platforms={listAiPlatforms()}
      accounts={targets.map((target) => ({
        accountId: target.accountId,
        platform: target.platform,
        displayName: target.displayName,
      }))}
      canCreatePosts={canCreatePosts}
      canUseTopPosts={can(role, "analytics.read")}
    />
  );
}

export default async function AIStudioPage({ params, searchParams }: PageProps<"/w/[workspaceSlug]/ai-studio">) {
  const { workspaceSlug } = await params;
  // Not-found for non-members and for roles without the section's permission.
  const { workspace } = await requireWorkspacePermission(workspaceSlug, "ai.use");

  // Search params are untrusted: an unknown tool opens the first one, never an error page.
  const query = await searchParams;
  const requested = Array.isArray(query.tool) ? query.tool[0] : query.tool;
  const tool: AiTool = isAiTool(requested) ? requested : "captions";

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="AI Studio"
        description="Draft captions, hashtags, rewrites and post ideas. You review every result before it is used: nothing here publishes or schedules by itself."
        className="pb-0"
      />
      <Suspense fallback={<AiStudioSkeleton />}>
        <Studio workspaceSlug={workspace.slug} tool={tool} />
      </Suspense>
    </div>
  );
}
