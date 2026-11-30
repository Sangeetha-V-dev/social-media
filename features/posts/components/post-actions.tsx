"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { FormError } from "@/components/forms/form-error";
import { Button, buttonVariants } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { routes } from "@/lib/constants/routes";

import { approvePostAction, deletePostAction, duplicatePostAction, submitForApprovalAction } from "../actions";
import type { PostPermissionsDto } from "../types";
import { RejectPostDialog } from "./reject-post-dialog";

export type PostActionsProps = {
  workspaceSlug: string;
  postId: string;
  /** `updatedAt` of the post as this page shows it: the version an approval or rejection is about. */
  updatedAt: string;
  permissions: PostPermissionsDto;
  /** Show "Submit for approval" on a draft (see the composer's `showSubmit`). */
  showSubmit: boolean;
};

type Pending = "submit" | "approve" | "duplicate" | "delete" | null;

/** Buttons of the post detail page. Only the ones the role may use are rendered. */
export function PostActions({ workspaceSlug, postId, updatedAt, permissions, showSubmit }: PostActionsProps) {
  const router = useRouter();
  const toast = useToast();
  const workspaceRoutes = routes.workspace(workspaceSlug);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending>(null);
  const [rejecting, setRejecting] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [, startTransition] = useTransition();

  function run(kind: Exclude<Pending, null>, work: () => Promise<string | null>) {
    setError(null);
    setPending(kind);
    startTransition(async () => {
      const failure = await work();
      setPending(null);
      if (failure) setError(failure);
    });
  }

  const submit = () =>
    run("submit", async () => {
      const result = await submitForApprovalAction({ workspaceSlug, postId });
      if (!result.ok) return result.error.message;
      toast.success("Submitted for approval", "The approvers of this workspace have been notified.");
      router.refresh();
      return null;
    });

  const approve = () =>
    run("approve", async () => {
      const result = await approvePostAction({ workspaceSlug, postId, expectedUpdatedAt: updatedAt });
      if (!result.ok) return result.error.message;
      toast.success("Post approved");
      router.refresh();
      return null;
    });

  const duplicate = () =>
    run("duplicate", async () => {
      const result = await duplicatePostAction({ workspaceSlug, postId });
      if (!result.ok) return result.error.message;
      toast.success("Draft created", "The copy is open in the composer.");
      router.push(workspaceRoutes.postEdit(result.data.postId));
      return null;
    });

  const remove = () =>
    run("delete", async () => {
      const result = await deletePostAction({ workspaceSlug, postId });
      setConfirmingDelete(false);
      if (!result.ok) return result.error.message;
      toast.success("Post deleted");
      router.push(workspaceRoutes.posts());
      return null;
    });

  const busy = pending !== null;
  const hasAny =
    permissions.canEdit || permissions.canDuplicate || permissions.canDelete || permissions.canApprove || permissions.canSubmit;
  if (!hasAny) return null;

  return (
    <div className="flex flex-col gap-3">
      <FormError message={error} />
      <div className="flex flex-wrap items-center gap-2">
        {permissions.canEdit ? (
          <Link href={workspaceRoutes.postEdit(postId)} className={buttonVariants({ variant: "secondary" })}>
            Edit
          </Link>
        ) : null}
        {permissions.canDuplicate ? (
          <Button loading={pending === "duplicate"} disabled={busy} onClick={duplicate}>
            Duplicate
          </Button>
        ) : null}
        {permissions.canDelete ? (
          <Button variant="danger" disabled={busy} onClick={() => setConfirmingDelete(true)}>
            Delete
          </Button>
        ) : null}
        {permissions.canSubmit && showSubmit ? (
          <Button variant="primary" loading={pending === "submit"} disabled={busy} onClick={submit}>
            Submit for approval
          </Button>
        ) : null}
        {permissions.canApprove ? (
          <>
            <Button disabled={busy} onClick={() => setRejecting(true)}>
              Reject
            </Button>
            <Button variant="primary" loading={pending === "approve"} disabled={busy} onClick={approve}>
              Approve
            </Button>
          </>
        ) : null}
      </div>

      <RejectPostDialog
        open={rejecting}
        onClose={() => setRejecting(false)}
        workspaceSlug={workspaceSlug}
        postId={postId}
        getExpectedUpdatedAt={() => updatedAt}
        onRejected={() => {
          setRejecting(false);
          toast.success("Post sent back", "The author has been told what to change.");
          router.refresh();
        }}
      />
      <ConfirmDialog
        open={confirmingDelete}
        onCancel={() => setConfirmingDelete(false)}
        onConfirm={remove}
        loading={pending === "delete"}
        title="Delete this post?"
        description="The post is removed from lists and from the schedule. Anything already published stays on the social platform."
        confirmLabel="Delete post"
      />
    </div>
  );
}
