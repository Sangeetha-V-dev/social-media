"use client";

import { Copy, EllipsisVertical, Eye, FileText, Pencil, Trash2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { PlatformIcon } from "@/components/shared/platform-icon";
import { StatusBadge } from "@/components/shared/status-badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { DropdownMenu, DropdownMenuItem, DropdownMenuLink, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { EmptyState } from "@/components/ui/empty-state";
import { focusRing } from "@/components/ui/styles";
import { useToast } from "@/components/ui/toast";
import { routes } from "@/lib/constants/routes";
import { can, type Role } from "@/lib/dal/permissions";
import { cn } from "@/lib/utils/cn";
import { formatInTimeZone } from "@/lib/utils/timezone";

import { approvePostAction, deletePostAction, duplicatePostAction } from "../actions";
import { getPostPermissions } from "../permissions";
import type { PostListItemDto } from "../types";

export type PostsTableProps = {
  workspaceSlug: string;
  timezone: string;
  /** The caller's role: decides which controls are shown. The server checks every action. */
  role: Role;
  posts: PostListItemDto[];
  /** True when a filter or a tab other than "All" is active (changes the empty text). */
  filtered: boolean;
};

function postName(post: PostListItemDto): string {
  return post.title ?? (post.excerpt || "Untitled post");
}

function whenText(post: PostListItemDto, timezone: string): { label: string; value: string } {
  if (post.publishedAt) return { label: "Published", value: formatInTimeZone(new Date(post.publishedAt), timezone) };
  if (post.scheduledAt && post.status !== "draft") {
    return {
      label: post.status === "pending_approval" ? "Requested for" : "Scheduled for",
      value: formatInTimeZone(new Date(post.scheduledAt), timezone),
    };
  }
  return { label: "Updated", value: formatInTimeZone(new Date(post.updatedAt), timezone) };
}

/** The posts list: one row per post, a menu per row and bulk actions on the selection. */
export function PostsTable({ workspaceSlug, timezone, role, posts, filtered }: PostsTableProps) {
  const router = useRouter();
  const toast = useToast();
  const workspaceRoutes = routes.workspace(workspaceSlug);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [confirmDelete, setConfirmDelete] = useState<string[] | null>(null);
  const [pending, startTransition] = useTransition();

  const canCreate = can(role, "posts.create");
  const byId = new Map(posts.map((post) => [post.id, post]));
  const permissionsOf = (post: PostListItemDto) => getPostPermissions(role, { status: post.status, isOwn: post.isOwn });
  const selected = selectedIds.flatMap((id) => {
    const post = byId.get(id);
    return post ? [post] : [];
  });
  const deletable = selected.filter((post) => permissionsOf(post).canDelete);
  const approvable = selected.filter((post) => permissionsOf(post).canApprove);

  /** Runs one action per post and reports how many worked, with the first reason when some did not. */
  function runOnEach(
    ids: readonly string[],
    action: (postId: string) => Promise<{ ok: true } | { ok: false; error: { message: string } }>,
    done: (count: number) => string,
  ) {
    startTransition(async () => {
      let succeeded = 0;
      let firstError: string | null = null;
      for (const postId of ids) {
        const result = await action(postId);
        if (result.ok) succeeded += 1;
        else firstError ??= result.error.message;
      }
      setConfirmDelete(null);
      setSelectedIds([]);
      if (succeeded > 0) toast.success(done(succeeded));
      if (firstError) {
        const failed = ids.length - succeeded;
        toast.error(failed === 1 ? "One post was not changed" : `${failed} posts were not changed`, firstError);
      }
      router.refresh();
    });
  }

  function duplicate(post: PostListItemDto) {
    startTransition(async () => {
      const result = await duplicatePostAction({ workspaceSlug, postId: post.id });
      if (!result.ok) {
        toast.error("The post could not be duplicated", result.error.message);
        return;
      }
      toast.success("Draft created", "The copy is open in the composer.");
      router.push(workspaceRoutes.postEdit(result.data.postId));
    });
  }

  const columns: DataTableColumn<PostListItemDto>[] = [
    {
      key: "post",
      header: "Post",
      cell: (post) => (
        <div className="flex min-w-0 flex-col gap-0.5 max-md:items-end max-md:text-right">
          <Link
            href={workspaceRoutes.post(post.id)}
            className={cn("max-w-full truncate rounded-xs font-medium text-text underline-offset-4 hover:underline md:max-w-xs", focusRing)}
          >
            {postName(post)}
          </Link>
          {post.title && post.excerpt ? (
            <span className="max-w-full truncate text-xs text-muted md:max-w-xs">{post.excerpt}</span>
          ) : null}
        </div>
      ),
    },
    {
      key: "status",
      header: "Status",
      cell: (post) => <StatusBadge domain="post" status={post.status} />,
    },
    {
      key: "accounts",
      header: "Accounts",
      cell: (post) =>
        post.targets.length === 0 ? (
          <span className="text-xs text-muted">None selected</span>
        ) : (
          <ul aria-label="Accounts" className="flex flex-wrap items-center gap-1">
            {post.targets.map((target) => (
              <li key={target.variantId} title={target.accountName ?? undefined}>
                <PlatformIcon platform={target.platform} size="sm" />
              </li>
            ))}
          </ul>
        ),
    },
    {
      key: "author",
      header: "Author",
      cell: (post) => (
        <span className="text-sm text-text">{post.isOwn ? "You" : (post.author?.name ?? "Former member")}</span>
      ),
    },
    {
      key: "when",
      header: "Date",
      cell: (post) => {
        const when = whenText(post, timezone);
        return (
          <span className="flex flex-col text-sm text-text tabular-nums max-md:items-end">
            <span className="text-xs text-muted">{when.label}</span>
            {when.value}
          </span>
        );
      },
    },
    {
      key: "actions",
      header: "Actions",
      align: "end",
      cell: (post) => {
        const permissions = permissionsOf(post);
        return (
          <DropdownMenu
            trigger={<EllipsisVertical aria-hidden="true" />}
            triggerAriaLabel={`Actions for ${postName(post)}`}
            triggerVariant="ghost"
            triggerSize="sm"
            triggerClassName="size-8 px-0"
            align="end"
          >
            <DropdownMenuLink href={workspaceRoutes.post(post.id)} icon={<Eye />}>
              View
            </DropdownMenuLink>
            {permissions.canEdit ? (
              <DropdownMenuLink href={workspaceRoutes.postEdit(post.id)} icon={<Pencil />}>
                Edit
              </DropdownMenuLink>
            ) : null}
            {permissions.canDuplicate ? (
              <DropdownMenuItem icon={<Copy />} onSelect={() => duplicate(post)}>
                Duplicate
              </DropdownMenuItem>
            ) : null}
            {permissions.canDelete ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="danger" icon={<Trash2 />} onSelect={() => setConfirmDelete([post.id])}>
                  Delete
                </DropdownMenuItem>
              </>
            ) : null}
          </DropdownMenu>
        );
      },
    },
  ];

  const deleteCount = confirmDelete?.length ?? 0;

  return (
    <>
      <DataTable
        caption="Posts"
        columns={columns}
        rows={posts}
        getRowId={(post) => post.id}
        getRowLabel={postName}
        // Rows are selectable only for roles that can do something with a selection.
        selectedIds={canCreate ? selectedIds : undefined}
        onSelectedIdsChange={canCreate ? setSelectedIds : undefined}
        bulkActions={
          <>
            {approvable.length > 0 ? (
              <Button
                size="sm"
                loading={pending}
                onClick={() =>
                  runOnEach(
                    approvable.map((post) => post.id),
                    (postId) =>
                      approvePostAction({
                        workspaceSlug,
                        postId,
                        // The version this list shows: a post edited since is not approved.
                        expectedUpdatedAt: byId.get(postId)?.updatedAt ?? "",
                      }),
                    (count) => (count === 1 ? "1 post approved" : `${count} posts approved`),
                  )
                }
              >
                Approve {approvable.length}
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="danger"
              disabled={deletable.length === 0 || pending}
              onClick={() => setConfirmDelete(deletable.map((post) => post.id))}
            >
              Delete {deletable.length}
            </Button>
          </>
        }
        empty={
          <EmptyState
            icon={<FileText />}
            title={filtered ? "No posts match these filters" : "No posts yet"}
            description={
              filtered
                ? "Change the tab or clear the filters to see more posts."
                : canCreate
                  ? "Create your first post."
                  : "Posts written by your team appear here."
            }
            action={
              !filtered && canCreate ? (
                <Link href={workspaceRoutes.create()} className={buttonVariants({ variant: "primary" })}>
                  Create post
                </Link>
              ) : undefined
            }
          />
        }
      />

      <ConfirmDialog
        open={confirmDelete !== null}
        onCancel={() => setConfirmDelete(null)}
        onConfirm={() =>
          runOnEach(
            confirmDelete ?? [],
            (postId) => deletePostAction({ workspaceSlug, postId }),
            (count) => (count === 1 ? "1 post deleted" : `${count} posts deleted`),
          )
        }
        loading={pending}
        title={deleteCount === 1 ? "Delete this post?" : `Delete ${deleteCount} posts?`}
        description="The post is removed from lists and from the schedule. Anything already published stays on the social platform."
        confirmLabel={deleteCount === 1 ? "Delete post" : "Delete posts"}
      />
    </>
  );
}
