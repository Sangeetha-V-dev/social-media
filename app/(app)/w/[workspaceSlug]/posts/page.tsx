import type { Metadata } from "next";
import Link from "next/link";

import { PageHeader } from "@/components/shared/page-header";
import { PermissionGate } from "@/components/shared/permission-gate";
import { buttonVariants } from "@/components/ui/button";
import { Pagination } from "@/components/ui/pagination";
import { PostStatusTabs } from "@/features/posts/components/post-status-tabs";
import { PostsFiltersForm } from "@/features/posts/components/posts-filters";
import { PostsTable } from "@/features/posts/components/posts-table";
import { countPostsByStatus, listComposerTargets, listPostAuthors, listPosts } from "@/features/posts/queries";
import { postCursorSchema, postFiltersSchema } from "@/features/posts/schemas";
import { routes } from "@/lib/constants/routes";
import { requireWorkspacePermission } from "@/lib/dal/workspace";

export const metadata: Metadata = { title: "Posts" };

function first(value: string | string[] | undefined): string | undefined {
  const single = Array.isArray(value) ? value[0] : value;
  return single ? single : undefined;
}

/**
 * Every post of the workspace by status. Every member can read the list; the controls to
 * create, edit, approve and delete are shown only to roles that may use them, and each
 * Server Action checks the role again.
 */
export default async function PostsPage({ params, searchParams }: PageProps<"/w/[workspaceSlug]/posts">) {
  const { workspaceSlug } = await params;
  // Not-found for non-members and for roles without the section's permission.
  const ctx = await requireWorkspacePermission(workspaceSlug, "workspace.read");
  const query = await searchParams;

  const filters = postFiltersSchema.parse({
    tab: first(query.tab),
    accountId: first(query.accountId),
    authorId: first(query.authorId),
    search: first(query.search),
    from: first(query.from),
    to: first(query.to),
  });
  const cursor = postCursorSchema.parse(first(query.cursor));
  const { tab = "all", ...otherFilters } = filters;

  const [page, counts, accounts, authors] = await Promise.all([
    listPosts(workspaceSlug, filters, cursor),
    countPostsByStatus(workspaceSlug, otherFilters),
    listComposerTargets(workspaceSlug),
    listPostAuthors(workspaceSlug),
  ]);

  const workspaceRoutes = routes.workspace(ctx.workspace.slug);
  const filtered = tab !== "all" || Object.values(otherFilters).some(Boolean);
  const linkFilters = { ...otherFilters, tab: tab === "all" ? undefined : tab };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Posts"
        description="Every draft, scheduled, published and failed post of this workspace."
        className="pb-0"
        actions={
          <PermissionGate role={ctx.role} permission="posts.create">
            <Link href={workspaceRoutes.create()} className={buttonVariants({ variant: "primary" })}>
              Create post
            </Link>
          </PermissionGate>
        }
      />

      <PostStatusTabs workspaceSlug={ctx.workspace.slug} active={tab} counts={counts} filters={otherFilters} />

      <PostsFiltersForm
        workspaceSlug={ctx.workspace.slug}
        filters={filters}
        accounts={accounts}
        authors={authors}
        timezone={ctx.workspace.timezone}
      />

      <PostsTable
        workspaceSlug={ctx.workspace.slug}
        timezone={ctx.workspace.timezone}
        role={ctx.role}
        posts={page.items}
        filtered={filtered}
      />

      {page.nextCursor || cursor ? (
        <Pagination
          label="Posts pages"
          summary={`Showing ${page.items.length} ${page.items.length === 1 ? "post" : "posts"}. Times are in ${ctx.workspace.timezone}.`}
          previousHref={cursor ? workspaceRoutes.posts(linkFilters) : undefined}
          nextHref={page.nextCursor ? workspaceRoutes.posts({ ...linkFilters, cursor: page.nextCursor }) : undefined}
        />
      ) : null}
    </div>
  );
}
