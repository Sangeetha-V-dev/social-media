import "server-only";

import { logger } from "@/lib/logger";
import { createAdminClient, type AdminSupabaseClient } from "@/lib/supabase/admin";

import { MEDIA_COLUMNS, type MediaRow } from "./assets";
import type { MediaKind } from "./types";
import { MEDIA_BUCKET } from "./upload-rules";

/**
 * The media steps that need the secret key. The request-time helpers take a workspace id
 * that the caller read from a verified membership, never from request input; the cleanup
 * helpers take it from the `media_assets` row itself.
 *
 * - `usage_counters` has no write grant for users; `increment_usage` is service-role only.
 * - `media_assets.status`, `size_bytes`, `mime_type` and `kind` have no update grant for users
 *   (migration 18): they say what Storage really holds, so only the server writes them, after
 *   it read the object's metadata. The quota release in `purgeDeletedMedia` relies on that.
 * - Contributors may upload but the storage policy lets only publishers delete objects, so
 *   a refused upload (wrong type, over the plan limit) is removed here.
 * - The daily cleanup job removes the files of deleted assets and abandoned uploads.
 */

/** Adds `deltaBytes` (may be negative) to the workspace's running storage total. Never throws. */
export async function adjustStorageUsage(
  workspaceId: string,
  deltaBytes: number,
  admin?: AdminSupabaseClient,
): Promise<boolean> {
  if (!Number.isFinite(deltaBytes) || deltaBytes === 0) return true;
  try {
    const { error } = await (admin ?? createAdminClient()).rpc("increment_usage", {
      p_workspace_id: workspaceId,
      p_metric: "storage_bytes",
      p_amount: Math.trunc(deltaBytes),
    });
    if (error) {
      logger.error("Storage usage could not be updated", { workspaceId, code: error.code, reason: error.message });
      return false;
    }
    return true;
  } catch (error) {
    logger.error("Storage usage could not be updated", { workspaceId, error });
    return false;
  }
}

/**
 * Removes one object of the workspace's own folder. Any other path is refused. Never throws.
 * Removing an object that does not exist succeeds, so the call can be repeated.
 */
export async function removeStoredObject(
  workspaceId: string,
  path: string,
  admin?: AdminSupabaseClient,
): Promise<boolean> {
  if (!path.startsWith(`${workspaceId}/`) || path.includes("..")) {
    logger.error("Refused to remove a storage object outside the workspace folder", { workspaceId });
    return false;
  }
  try {
    const { error } = await (admin ?? createAdminClient()).storage.from(MEDIA_BUCKET).remove([path]);
    if (error) {
      logger.warn("Storage object could not be removed", { workspaceId, reason: error.message });
      return false;
    }
    return true;
  } catch (error) {
    logger.warn("Storage object could not be removed", { workspaceId, error });
    return false;
  }
}

export type FinalizeUploadInput = {
  /** What Storage reports for the object, never what the browser claimed. */
  sizeBytes: number;
  mimeType: string;
  kind: MediaKind;
  /** Display hints measured by the browser. */
  width: number | null;
  height: number | null;
  durationMs: number | null;
};

export type FinalizeUploadResult =
  | { status: "finalized"; row: MediaRow }
  /** The row was not `uploading` any more: another request finished or refused it first. */
  | { status: "not_uploading" }
  | { status: "error"; code: string | null };

/**
 * Marks a reserved upload `ready` with the size and type read from Storage. One statement
 * that only matches a row still `uploading`, so of two parallel requests one finalises (and
 * counts the bytes) and the other gets `not_uploading`. Never throws.
 */
export async function finalizeUpload(
  workspaceId: string,
  assetId: string,
  input: FinalizeUploadInput,
  admin?: AdminSupabaseClient,
): Promise<FinalizeUploadResult> {
  try {
    const { data, error } = await (admin ?? createAdminClient())
      .from("media_assets")
      .update({
        size_bytes: input.sizeBytes,
        mime_type: input.mimeType,
        kind: input.kind,
        width: input.width,
        height: input.height,
        duration_ms: input.kind === "video" ? input.durationMs : null,
        status: "ready",
      })
      .eq("id", assetId)
      .eq("workspace_id", workspaceId)
      .eq("status", "uploading")
      .select(MEDIA_COLUMNS)
      .maybeSingle();
    if (error) {
      logger.error("Media asset could not be finalised", { workspaceId, assetId, code: error.code, reason: error.message });
      return { status: "error", code: error.code ?? null };
    }
    return data ? { status: "finalized", row: data } : { status: "not_uploading" };
  } catch (error) {
    logger.error("Media asset could not be finalised", { workspaceId, assetId, error });
    return { status: "error", code: null };
  }
}

/** Marks a reserved upload `failed` (refused file, or no upload address). Never throws. */
export async function markUploadFailed(
  workspaceId: string,
  assetId: string,
  admin?: AdminSupabaseClient,
): Promise<boolean> {
  try {
    const { error } = await (admin ?? createAdminClient())
      .from("media_assets")
      .update({ status: "failed" })
      .eq("id", assetId)
      .eq("workspace_id", workspaceId)
      .eq("status", "uploading");
    if (error) {
      logger.warn("Media asset could not be marked as failed", { workspaceId, assetId, code: error.code });
      return false;
    }
    return true;
  } catch (error) {
    logger.warn("Media asset could not be marked as failed", { workspaceId, assetId, error });
    return false;
  }
}

// ---------------------------------------------------------------------------
// Cleanup job (features/maintenance/worker.ts)
// ---------------------------------------------------------------------------

const DAY_MS = 24 * 60 * 60 * 1000;

/** A soft-deleted asset keeps its file this long (docs/DATABASE_SCHEMA.md section 10). */
export const DELETED_MEDIA_RETENTION_DAYS = 30;
/** An upload that never finished is abandoned after this long. */
export const STUCK_UPLOAD_HOURS = 24;
const CLEANUP_PAGE_SIZE = 100;

export type MediaCleanupOptions = {
  admin: AdminSupabaseClient;
  now: Date;
  /** True when the job's time budget is used up: the step stops before the next asset. */
  shouldStop: () => boolean;
};

export type PurgeDeletedMediaStats = {
  /** Assets whose file and row were removed by this run. */
  purged: number;
  /** Bytes given back to the plans' storage quota. */
  bytesReleased: number;
  /** Assets a post still points at (`post_media`): left alone. */
  stillReferenced: number;
  /** Assets whose file or row could not be removed; tried again on the next run. */
  failed: number;
  /** Assets removed whose quota could not be given back (logged with the amount). */
  releaseFailed: number;
  stoppedEarly: boolean;
};

/**
 * Removes the file and the row of every asset that was soft-deleted more than
 * `DELETED_MEDIA_RETENTION_DAYS` ago, and gives its bytes back to the workspace's storage
 * quota exactly once.
 *
 * How "exactly once" works. `media_assets` has no "quota released" column, so the row
 * itself is the marker:
 *   1. the file is removed (repeatable: removing a missing object succeeds);
 *   2. the row is deleted with `DELETE ... RETURNING`; one statement, so of two overlapping
 *      runs only one gets the row back;
 *   3. only the run that got the row back calls `increment_usage` with the negative size.
 * A later run cannot release again because the row is gone. If the process dies between
 * step 2 and step 3 the bytes are not given back (never twice); closing that window needs
 * one database function that deletes and decrements in a single transaction.
 *
 * Only `ready` assets were ever counted (`completeUploadAction`), so only they are released.
 * The amount released is the row's `size_bytes`. That is safe because a row becomes `ready`
 * only through `finalizeUpload`, which writes the size Storage reported, and a user session
 * has no update grant on `size_bytes` or `status` (migration 18; pgTAP 120).
 * An asset that a post still references is skipped: its foreign key is `on delete no action`.
 */
export async function purgeDeletedMedia(options: MediaCleanupOptions): Promise<PurgeDeletedMediaStats> {
  const { admin, now, shouldStop } = options;
  const stats: PurgeDeletedMediaStats = {
    purged: 0,
    bytesReleased: 0,
    stillReferenced: 0,
    failed: 0,
    releaseFailed: 0,
    stoppedEarly: false,
  };
  const cutoff = new Date(now.getTime() - DELETED_MEDIA_RETENTION_DAYS * DAY_MS).toISOString();

  let afterId: string | null = null;
  for (;;) {
    let query = admin
      .from("media_assets")
      .select("id, workspace_id, bucket, storage_path")
      .not("deleted_at", "is", null)
      .lt("deleted_at", cutoff)
      .order("id", { ascending: true })
      .limit(CLEANUP_PAGE_SIZE);
    if (afterId !== null) query = query.gt("id", afterId);
    const { data: assets, error } = await query;
    if (error) throw new Error("The deleted media assets could not be listed.");
    if (!assets || assets.length === 0) break;
    afterId = assets[assets.length - 1]?.id ?? null;

    for (const asset of assets) {
      if (shouldStop()) {
        stats.stoppedEarly = true;
        return stats;
      }
      // Every statement below is scoped to the workspace of the asset row itself.
      const workspaceId = asset.workspace_id;

      const { data: references, error: referencesError } = await admin
        .from("post_media")
        .select("id")
        .eq("workspace_id", workspaceId)
        .eq("media_asset_id", asset.id)
        .limit(1);
      if (referencesError) {
        stats.failed += 1;
        continue;
      }
      if ((references ?? []).length > 0) {
        stats.stillReferenced += 1;
        continue;
      }

      if (asset.bucket !== MEDIA_BUCKET || !(await removeStoredObject(workspaceId, asset.storage_path, admin))) {
        stats.failed += 1;
        continue;
      }

      const { data: removed, error: removeError } = await admin
        .from("media_assets")
        .delete()
        .eq("id", asset.id)
        .eq("workspace_id", workspaceId)
        .not("deleted_at", "is", null)
        .select("id, size_bytes, status");
      if (removeError) {
        // 23503: a post started pointing at the asset between the check and the delete.
        if (removeError.code === "23503") stats.stillReferenced += 1;
        else stats.failed += 1;
        logger.warn("media.purge_row_failed", { workspaceId, assetId: asset.id, code: removeError.code });
        continue;
      }
      const row = removed?.[0];
      // No row: another run removed it first, and that run released the quota.
      if (!row) continue;
      stats.purged += 1;

      if (row.status !== "ready" || row.size_bytes <= 0) continue;
      if (await adjustStorageUsage(workspaceId, -row.size_bytes, admin)) {
        stats.bytesReleased += row.size_bytes;
      } else {
        stats.releaseFailed += 1;
        // The row is gone, so this cannot be retried: the line is the record for a manual fix.
        logger.error("media.quota_release_failed", { workspaceId, assetId: asset.id, bytes: row.size_bytes });
      }
    }

    if (assets.length < CLEANUP_PAGE_SIZE) break;
  }
  return stats;
}

export type ReapStuckUploadsStats = {
  /** Abandoned uploads whose partial file and row were removed. */
  reaped: number;
  failed: number;
  stoppedEarly: boolean;
};

/**
 * Removes uploads that have been `uploading` for more than `STUCK_UPLOAD_HOURS` (the browser
 * went away before `completeUploadAction`), with any partial object, and the rows of uploads
 * that were refused (`failed`) that long ago.
 *
 * Order, so that an upload finishing at the same moment never loses its file:
 *   1. `uploading` → `failed`, only if it is still `uploading` (from here on
 *      `completeUploadAction` refuses it);
 *   2. the object is removed (repeatable);
 *   3. the `failed` row is deleted.
 * If step 2 or 3 fails the row stays `failed` and the next run finishes the work.
 * Nothing is given back to the quota: an upload is counted only when it becomes `ready`.
 */
export async function reapStuckUploads(options: MediaCleanupOptions): Promise<ReapStuckUploadsStats> {
  const { admin, now, shouldStop } = options;
  const stats: ReapStuckUploadsStats = { reaped: 0, failed: 0, stoppedEarly: false };
  const cutoff = new Date(now.getTime() - STUCK_UPLOAD_HOURS * 60 * 60 * 1000).toISOString();

  let afterId: string | null = null;
  for (;;) {
    let query = admin
      .from("media_assets")
      .select("id, workspace_id, bucket, storage_path, status")
      .in("status", ["uploading", "failed"])
      .lt("created_at", cutoff)
      .order("id", { ascending: true })
      .limit(CLEANUP_PAGE_SIZE);
    if (afterId !== null) query = query.gt("id", afterId);
    const { data: uploads, error } = await query;
    if (error) throw new Error("The unfinished uploads could not be listed.");
    if (!uploads || uploads.length === 0) break;
    afterId = uploads[uploads.length - 1]?.id ?? null;

    for (const upload of uploads) {
      if (shouldStop()) {
        stats.stoppedEarly = true;
        return stats;
      }
      const workspaceId = upload.workspace_id;
      if (upload.bucket !== MEDIA_BUCKET) {
        stats.failed += 1;
        continue;
      }

      if (upload.status === "uploading") {
        const { data: claimed, error: claimError } = await admin
          .from("media_assets")
          .update({ status: "failed" })
          .eq("id", upload.id)
          .eq("workspace_id", workspaceId)
          .eq("status", "uploading")
          .select("id");
        if (claimError) {
          stats.failed += 1;
          continue;
        }
        // Finished (or removed) in the meantime: not ours to touch.
        if ((claimed ?? []).length === 0) continue;
      }

      if (!(await removeStoredObject(workspaceId, upload.storage_path, admin))) {
        stats.failed += 1;
        continue;
      }
      const { data: removed, error: removeError } = await admin
        .from("media_assets")
        .delete()
        .eq("id", upload.id)
        .eq("workspace_id", workspaceId)
        .eq("status", "failed")
        .select("id");
      if (removeError) {
        stats.failed += 1;
        logger.warn("media.reap_upload_failed", { workspaceId, assetId: upload.id, code: removeError.code });
        continue;
      }
      if ((removed ?? []).length > 0) stats.reaped += 1;
    }

    if (uploads.length < CLEANUP_PAGE_SIZE) break;
  }
  return stats;
}
