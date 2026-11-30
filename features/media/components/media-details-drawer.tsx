"use client";

import Link from "next/link";
import { useRef, useState, useTransition } from "react";

import { FormError } from "@/components/forms/form-error";
import { StatusBadge, STATUS_STYLES, type PostStatus } from "@/components/shared/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Drawer } from "@/components/ui/drawer";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { routes } from "@/lib/constants/routes";
import { formatInTimeZone } from "@/lib/utils/timezone";

import { deleteMediaAssetAction, updateMediaAssetAction } from "../actions";
import type { MediaAssetDto, MediaUsageDto } from "../types";
import { MAX_ALT_TEXT_LENGTH, formatBytes } from "../upload-rules";
import { MediaThumb } from "./media-thumb";

export type MediaDetailsDrawerProps = {
  workspaceSlug: string;
  timezone: string;
  asset: MediaAssetDto;
  usage: MediaUsageDto[];
  /** Role may change this asset (editors and above, or the uploader). The server checks again. */
  canEdit: boolean;
  canDelete: boolean;
  onClose: () => void;
  /** Called after a successful save or delete so the page can reload its data. */
  onChanged: (change: "updated" | "deleted") => void;
};

function isPostStatus(value: string): value is PostStatus {
  return value in STATUS_STYLES.post;
}

function formatDuration(durationMs: number): string {
  const seconds = Math.round(durationMs / 1000);
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
}

/** Details of one asset: preview, facts, editable alt text, folder and tags, and where it is used. */
export function MediaDetailsDrawer({
  workspaceSlug,
  timezone,
  asset,
  usage,
  canEdit,
  canDelete,
  onClose,
  onChanged,
}: MediaDetailsDrawerProps) {
  const toast = useToast();
  const errorRef = useRef<HTMLDivElement>(null);
  const [altText, setAltText] = useState(asset.altText ?? "");
  const [folder, setFolder] = useState(asset.folder);
  const [tags, setTags] = useState(asset.tags.join(", "));
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [saving, startSaving] = useTransition();
  const [deleting, startDeleting] = useTransition();

  const workspaceRoutes = routes.workspace(workspaceSlug);
  const isImage = asset.kind === "image" || asset.kind === "gif";

  function save() {
    setError(null);
    setFieldErrors({});
    startSaving(async () => {
      const result = await updateMediaAssetAction({
        workspaceSlug,
        assetId: asset.id,
        altText,
        folder,
        tags: tags.split(","),
      });
      if (!result.ok) {
        setError(result.error.message);
        setFieldErrors(result.error.fieldErrors ?? {});
        errorRef.current?.focus();
        return;
      }
      toast.success("Details saved");
      onChanged("updated");
    });
  }

  function remove() {
    startDeleting(async () => {
      const result = await deleteMediaAssetAction({ workspaceSlug, assetIds: [asset.id] });
      setConfirmingDelete(false);
      if (!result.ok) {
        setError(result.error.message);
        errorRef.current?.focus();
        return;
      }
      toast.success("File deleted", asset.fileName);
      onChanged("deleted");
    });
  }

  return (
    <Drawer
      open
      onClose={onClose}
      title="File details"
      description={asset.fileName}
      footer={
        <>
          {canDelete ? (
            <Button variant="danger" className="mr-auto" onClick={() => setConfirmingDelete(true)}>
              Delete file
            </Button>
          ) : null}
          <Button onClick={onClose}>Close</Button>
          {canEdit ? (
            <Button variant="primary" loading={saving} onClick={save}>
              Save details
            </Button>
          ) : null}
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <FormError ref={errorRef} message={error} />

        <MediaThumb
          kind={asset.kind}
          previewUrl={asset.previewUrl}
          alt={asset.altText ?? ""}
          className="aspect-video max-h-64"
        />

        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
          <dt className="text-muted">Type</dt>
          <dd className="text-text">{asset.mimeType}</dd>
          <dt className="text-muted">Size</dt>
          <dd className="text-text tabular-nums">{formatBytes(asset.sizeBytes)}</dd>
          <dt className="text-muted">Dimensions</dt>
          <dd className="text-text tabular-nums">
            {asset.width && asset.height ? `${asset.width} × ${asset.height} px` : "Not known"}
          </dd>
          {asset.kind === "video" ? (
            <>
              <dt className="text-muted">Duration</dt>
              <dd className="text-text tabular-nums">
                {asset.durationMs === null ? "Not known" : formatDuration(asset.durationMs)}
              </dd>
            </>
          ) : null}
          <dt className="text-muted">Uploaded</dt>
          <dd className="text-text">
            {formatInTimeZone(new Date(asset.createdAt), timezone)}
            {asset.isOwn ? " by you" : ""}
          </dd>
        </dl>

        {canEdit ? (
          <div className="flex flex-col gap-4">
            <Field
              label={isImage ? "Alt text" : "Description"}
              hint={
                isImage
                  ? "Describe the image for people who cannot see it. Used as the default when the image is added to a post."
                  : "A short description of the file."
              }
              error={fieldErrors.altText?.[0]}
            >
              <Textarea
                rows={3}
                maxLength={MAX_ALT_TEXT_LENGTH}
                value={altText}
                onChange={(event) => setAltText(event.target.value)}
              />
            </Field>
            <Field label="Folder" hint="For example /Campaigns/Spring. Use / for the top level." error={fieldErrors.folder?.[0]}>
              <Input value={folder} onChange={(event) => setFolder(event.target.value)} />
            </Field>
            <Field label="Tags" hint="Separate tags with commas." error={fieldErrors.tags?.[0]}>
              <Input value={tags} onChange={(event) => setTags(event.target.value)} />
            </Field>
          </div>
        ) : (
          <div className="flex flex-col gap-3 text-sm">
            <p>
              <span className="text-muted">Alt text: </span>
              <span className="text-text">{asset.altText ?? "None"}</span>
            </p>
            <p>
              <span className="text-muted">Folder: </span>
              <span className="text-text">{asset.folder}</span>
            </p>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-muted">Tags:</span>
              {asset.tags.length > 0 ? asset.tags.map((tag) => <Badge key={tag}>{tag}</Badge>) : <span>None</span>}
            </div>
          </div>
        )}

        <section aria-labelledby="media-usage-heading" className="flex flex-col gap-2">
          <h3 id="media-usage-heading" className="text-sm font-medium text-text">
            Used in
          </h3>
          {usage.length === 0 ? (
            <p className="text-sm text-muted">This file is not used in any post yet.</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {usage.map((post) => (
                <li
                  key={post.postId}
                  className="flex items-center justify-between gap-3 rounded-control border border-border px-3 py-2"
                >
                  <Link
                    href={workspaceRoutes.post(post.postId)}
                    className="min-w-0 truncate text-sm text-primary underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                  >
                    {post.title ?? (post.excerpt || "Untitled post")}
                  </Link>
                  {isPostStatus(post.status) ? (
                    <StatusBadge domain="post" status={post.status} />
                  ) : (
                    <Badge>{post.status}</Badge>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <ConfirmDialog
        open={confirmingDelete}
        onCancel={() => setConfirmingDelete(false)}
        onConfirm={remove}
        loading={deleting}
        title="Delete this file?"
        description={`${asset.fileName} will be removed from the library. Posts that already use it keep their text but lose this file. A file used by a scheduled post cannot be deleted.`}
        confirmLabel="Delete file"
      />
    </Drawer>
  );
}
