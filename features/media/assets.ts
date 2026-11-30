import "server-only";

import type { WorkspaceContext } from "@/lib/dal/workspace";
import { logger } from "@/lib/logger";

import { MEDIA_KINDS, MEDIA_STATUSES, type MediaAssetDto, type MediaKind, type MediaStatus } from "./types";
import { MEDIA_BUCKET, PREVIEW_URL_TTL_SECONDS } from "./upload-rules";

/** Row mapping and preview URLs shared by the media queries and actions. */

export const MEDIA_COLUMNS =
  "id, workspace_id, uploaded_by, bucket, storage_path, file_name, mime_type, kind, size_bytes, width, height, duration_ms, alt_text, folder, tags, status, created_at";

export type MediaRow = {
  id: string;
  workspace_id: string;
  uploaded_by: string | null;
  bucket: string;
  storage_path: string;
  file_name: string;
  mime_type: string;
  kind: string;
  size_bytes: number;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
  alt_text: string | null;
  folder: string;
  tags: string[];
  status: string;
  created_at: string;
};

function isKind(value: string): value is MediaKind {
  return (MEDIA_KINDS as readonly string[]).includes(value);
}

function isStatus(value: string): value is MediaStatus {
  return (MEDIA_STATUSES as readonly string[]).includes(value);
}

export function toMediaAssetDto(row: MediaRow, userId: string, previewUrl: string | null): MediaAssetDto {
  return {
    id: row.id,
    fileName: row.file_name,
    mimeType: row.mime_type,
    kind: isKind(row.kind) ? row.kind : "document",
    sizeBytes: row.size_bytes,
    width: row.width,
    height: row.height,
    durationMs: row.duration_ms,
    altText: row.alt_text,
    folder: row.folder,
    tags: row.tags,
    status: isStatus(row.status) ? row.status : "failed",
    uploadedBy: row.uploaded_by,
    isOwn: row.uploaded_by !== null && row.uploaded_by === userId,
    createdAt: row.created_at,
    previewUrl,
  };
}

/**
 * Short-lived signed URLs for files of the caller's workspace, keyed by storage path.
 * Uses the user session, so the storage policy decides again. Paths outside the workspace
 * folder are skipped. A failure gives an empty map: the grid then shows a placeholder.
 */
export async function signPreviewUrls(
  ctx: Pick<WorkspaceContext, "supabase" | "workspace">,
  paths: readonly string[],
): Promise<Map<string, string>> {
  const urls = new Map<string, string>();
  const own = [...new Set(paths)].filter((path) => path.startsWith(`${ctx.workspace.id}/`));
  if (own.length === 0) return urls;

  const { data, error } = await ctx.supabase.storage
    .from(MEDIA_BUCKET)
    .createSignedUrls(own, PREVIEW_URL_TTL_SECONDS);
  if (error || !data) {
    logger.warn("Media preview URLs could not be signed", { workspaceId: ctx.workspace.id, count: own.length });
    return urls;
  }
  for (const entry of data) {
    if (entry.path && entry.signedUrl && !entry.error) urls.set(entry.path, entry.signedUrl);
  }
  return urls;
}

export async function toMediaAssetDtos(
  ctx: Pick<WorkspaceContext, "supabase" | "workspace" | "user">,
  rows: readonly MediaRow[],
): Promise<MediaAssetDto[]> {
  const urls = await signPreviewUrls(
    ctx,
    rows.filter((row) => row.status === "ready").map((row) => row.storage_path),
  );
  return rows.map((row) => toMediaAssetDto(row, ctx.user.id, urls.get(row.storage_path) ?? null));
}
