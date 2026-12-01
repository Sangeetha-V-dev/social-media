"use server";

import { randomUUID } from "node:crypto";

import { revalidatePath } from "next/cache";

import { assertWithinLimit } from "@/features/billing/limits";
import { internalFailure, validationFailure, workspaceSlugOf } from "@/features/workspaces/action-helpers";
import { logActivity } from "@/lib/audit/log";
import { routes } from "@/lib/constants/routes";
import { can, canDeleteMedia } from "@/lib/dal/permissions";
import { authorizeAction, type WorkspaceContext } from "@/lib/dal/workspace";
import { rateLimit } from "@/lib/security/rate-limit";
import { fail, ok, type ActionResult } from "@/lib/utils/result";
import type { Page } from "@/lib/validations/common";

import { MEDIA_COLUMNS, toMediaAssetDtos, type MediaRow } from "./assets";
import { deleteBlockedMessage, findDeleteBlockers } from "./delete-protection";
import { fetchMediaPage, fetchMediaUsage } from "./queries";
import {
  completeUploadSchema,
  createUploadSchema,
  deleteMediaAssetSchema,
  listMediaPickerSchema,
  updateMediaAssetSchema,
  type CompleteUploadInput,
  type CreateUploadInput,
  type DeleteMediaAssetInput,
  type ListMediaPickerInput,
  type UpdateMediaAssetInput,
} from "./schemas";
import type { MediaAssetDto, UploadTargetDto } from "./types";
import {
  MEDIA_BUCKET,
  buildStoragePath,
  checkUploadCandidate,
  normalizeFolder,
  uploadMethodFor,
} from "./upload-rules";
import { adjustStorageUsage, finalizeUpload, markUploadFailed, removeStoredObject } from "./worker";

/**
 * Media Server Actions (docs/API_DOCUMENTATION.md 4.5). Every one is a public endpoint:
 * session → membership → permission → rate limit → Zod → plan limit → work → audit log.
 *
 * Upload is three steps so the file never passes through a Next.js function:
 *   1. `createUploadAction` checks type, size and the plan's storage limit and reserves a row.
 *   2. The browser sends the file straight to Supabase Storage (signed URL, or the resumable
 *      protocol with the user session for files above 6 MB).
 *   3. `completeUploadAction` reads what Storage really holds and only then marks the row ready.
 *
 * The database holds the same line: a user session cannot write `status`, `size_bytes`,
 * `mime_type` or `kind` of a row, and Storage accepts an object only at the path of a row the
 * caller reserved. Step 3 therefore writes through `features/media/worker.ts`, with the
 * workspace id of the verified membership.
 */

type Failure<T> = Extract<ActionResult<T>, { ok: false }>;

async function checkWriteRate<T>(ctx: WorkspaceContext): Promise<Failure<T> | null> {
  const limit = await rateLimit("postWrite", ctx.user.id);
  if (limit.allowed) return null;
  return fail<T>("RATE_LIMITED", "You are making changes too quickly. Wait a moment and try again.", {
    retryAfterSeconds: limit.retryAfterSeconds,
  }) as Failure<T>;
}

function mediaPath(ctx: WorkspaceContext): string {
  return routes.workspace(ctx.workspace.slug).media();
}

/** The asset row, only when it belongs to the caller's workspace and is not deleted. */
async function findAsset(ctx: WorkspaceContext, assetId: string) {
  return ctx.supabase
    .from("media_assets")
    .select(MEDIA_COLUMNS)
    .eq("id", assetId)
    .eq("workspace_id", ctx.workspace.id)
    .is("deleted_at", null)
    .maybeSingle();
}

async function toDto(ctx: WorkspaceContext, row: MediaRow): Promise<MediaAssetDto | null> {
  const [dto] = await toMediaAssetDtos(ctx, [row]);
  return dto ?? null;
}

/** Editors and above change any asset; contributors only their own uploads (same rule as the RLS policy). */
function canChangeAsset(ctx: WorkspaceContext, row: Pick<MediaRow, "uploaded_by">): boolean {
  return can(ctx.role, "media.delete_any") || row.uploaded_by === ctx.user.id;
}

/**
 * Step 1 of an upload. Returns where the browser must send the file. Nothing is trusted yet:
 * the name, type and size are the browser's claim and are checked again in step 3.
 */
export async function createUploadAction(input: CreateUploadInput): Promise<ActionResult<UploadTargetDto>> {
  const auth = await authorizeAction<UploadTargetDto>(workspaceSlugOf(input), "media.upload");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const limited = await checkWriteRate<UploadTargetDto>(ctx);
  if (limited) return limited;

  const parsed = createUploadSchema.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0]?.message;
    return validationFailure(parsed.error, first ?? "This file cannot be uploaded.");
  }
  const { fileName, mimeType, sizeBytes } = parsed.data;

  const check = checkUploadCandidate({ mimeType, sizeBytes });
  if (!check.ok) return fail("VALIDATION", check.message);

  const storage = await assertWithinLimit(ctx, "storage_bytes", sizeBytes);
  if (!storage.ok) return storage;

  const assetId = randomUUID();
  const path = buildStoragePath(ctx.workspace.id, assetId, fileName);
  const method = uploadMethodFor(sizeBytes);

  const { error: insertError } = await ctx.supabase.from("media_assets").insert({
    id: assetId,
    workspace_id: ctx.workspace.id,
    uploaded_by: ctx.user.id,
    bucket: MEDIA_BUCKET,
    storage_path: path,
    file_name: fileName,
    mime_type: mimeType,
    kind: check.kind,
    size_bytes: sizeBytes,
    folder: normalizeFolder(parsed.data.folder ?? "/"),
  });
  if (insertError) return internalFailure("Media asset could not be reserved", insertError);

  let signedUploadToken: string | null = null;
  if (method === "signed") {
    const { data, error } = await ctx.supabase.storage.from(MEDIA_BUCKET).createSignedUploadUrl(path);
    if (error || !data) {
      await markUploadFailed(ctx.workspace.id, assetId);
      return internalFailure("Signed upload URL could not be created", { message: error?.message });
    }
    signedUploadToken = data.token;
  }

  return ok({ assetId, bucket: MEDIA_BUCKET, path, method, signedUploadToken });
}

/**
 * Step 3 of an upload. The size and type come from Storage, not from the browser; a file
 * that turns out to be the wrong type or over the plan limit is removed again. Width, height
 * and duration are display hints measured by the browser.
 */
export async function completeUploadAction(input: CompleteUploadInput): Promise<ActionResult<MediaAssetDto>> {
  const auth = await authorizeAction<MediaAssetDto>(workspaceSlugOf(input), "media.upload");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const limited = await checkWriteRate<MediaAssetDto>(ctx);
  if (limited) return limited;

  const parsed = completeUploadSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);

  const { data: row, error: findError } = await findAsset(ctx, parsed.data.assetId);
  if (findError) return internalFailure("Media asset lookup failed", findError);
  if (!row) return fail("NOT_FOUND", "This upload does not exist or you do not have access to it.");
  if (!canChangeAsset(ctx, row)) return fail("FORBIDDEN", "Only the person who started this upload can finish it.");

  if (row.status === "ready") {
    const dto = await toDto(ctx, row);
    return dto ? ok(dto) : internalFailure("Media asset could not be mapped", {});
  }
  if (row.status !== "uploading") {
    return fail("CONFLICT", "This upload was refused earlier. Upload the file again.");
  }

  const { data: object, error: infoError } = await ctx.supabase.storage.from(MEDIA_BUCKET).info(row.storage_path);
  if (infoError || !object) {
    return fail("CONFLICT", "The file has not arrived in storage. Upload it again.");
  }

  const realSize = typeof object.size === "number" ? object.size : Number.NaN;
  const realType = (object.contentType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  const check = checkUploadCandidate({ mimeType: realType, sizeBytes: realSize });

  async function refuse<T>(result: Failure<T>): Promise<Failure<T>> {
    await removeStoredObject(ctx.workspace.id, row!.storage_path);
    await markUploadFailed(ctx.workspace.id, row!.id);
    return result;
  }

  if (!check.ok) return refuse(fail("VALIDATION", check.message) as Failure<MediaAssetDto>);

  const storage = await assertWithinLimit(ctx, "storage_bytes", realSize);
  if (!storage.ok) return refuse(storage);

  // `row.id` was read above with the workspace of the verified membership, and the caller may
  // finish this upload (`canChangeAsset`). The write itself needs the secret key.
  const finalized = await finalizeUpload(ctx.workspace.id, row.id, {
    sizeBytes: realSize,
    mimeType: realType,
    kind: check.kind,
    width: parsed.data.width ?? null,
    height: parsed.data.height ?? null,
    durationMs: parsed.data.durationMs ?? null,
  });
  if (finalized.status === "error") return fail("INTERNAL", "Something went wrong on our side. Try again in a moment.");

  if (finalized.status === "not_uploading") {
    // Another request finished this upload first; the usage was counted there.
    const { data: current } = await findAsset(ctx, row.id);
    const dto = current ? await toDto(ctx, current) : null;
    return dto ? ok(dto) : fail("CONFLICT", "This upload could not be finished. Reload and try again.");
  }
  const updated = finalized.row;

  await adjustStorageUsage(ctx.workspace.id, realSize);
  await logActivity(
    ctx,
    "media.uploaded",
    { type: "media_asset", id: updated.id },
    { file_name: updated.file_name, mime_type: realType, size_bytes: realSize },
  );
  revalidatePath(mediaPath(ctx));

  const dto = await toDto(ctx, updated);
  return dto ? ok(dto) : internalFailure("Media asset could not be mapped", {});
}

/** Changes alt text, folder and tags. Contributors change only their own uploads. */
export async function updateMediaAssetAction(input: UpdateMediaAssetInput): Promise<ActionResult<MediaAssetDto>> {
  const auth = await authorizeAction<MediaAssetDto>(workspaceSlugOf(input), "media.upload");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const limited = await checkWriteRate<MediaAssetDto>(ctx);
  if (limited) return limited;

  const parsed = updateMediaAssetSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);
  const { assetId, altText, folder, tags } = parsed.data;

  const { data: row, error: findError } = await findAsset(ctx, assetId);
  if (findError) return internalFailure("Media asset lookup failed", findError);
  if (!row) return fail("NOT_FOUND", "This file does not exist or you do not have access to it.");
  if (!canChangeAsset(ctx, row)) {
    return fail("FORBIDDEN", "With your role you can change only the files you uploaded.");
  }

  const changes: { alt_text?: string | null; folder?: string; tags?: string[] } = {};
  if (altText !== undefined) changes.alt_text = altText.length > 0 ? altText : null;
  if (folder !== undefined) changes.folder = folder;
  if (tags !== undefined) changes.tags = tags;
  if (Object.keys(changes).length === 0) {
    const dto = await toDto(ctx, row);
    return dto ? ok(dto) : internalFailure("Media asset could not be mapped", {});
  }

  const { data: updated, error } = await ctx.supabase
    .from("media_assets")
    .update(changes)
    .eq("id", assetId)
    .eq("workspace_id", ctx.workspace.id)
    .is("deleted_at", null)
    .select(MEDIA_COLUMNS)
    .maybeSingle();
  if (error) return internalFailure("Media asset could not be updated", error);
  if (!updated) return fail("NOT_FOUND", "This file does not exist or you do not have access to it.");

  await logActivity(
    ctx,
    "media.updated",
    { type: "media_asset", id: updated.id },
    { fields: Object.keys(changes), folder: updated.folder, tags: updated.tags },
  );
  revalidatePath(mediaPath(ctx));

  const dto = await toDto(ctx, updated);
  return dto ? ok(dto) : internalFailure("Media asset could not be mapped", {});
}

/**
 * Soft-deletes assets. Refused (`CONFLICT`) while any of them is used by a scheduled or
 * publishing post; nothing is deleted in that case. Editors and above delete any asset,
 * contributors only their own. The file itself is removed later by the cleanup job.
 */
export async function deleteMediaAssetAction(input: DeleteMediaAssetInput): Promise<ActionResult> {
  const auth = await authorizeAction(workspaceSlugOf(input), "media.delete_own");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const limited = await checkWriteRate<void>(ctx);
  if (limited) return limited;

  const parsed = deleteMediaAssetSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);
  const assetIds = [...new Set(parsed.data.assetIds)];

  const { data: rows, error: findError } = await ctx.supabase
    .from("media_assets")
    .select("id, uploaded_by, file_name, size_bytes")
    .eq("workspace_id", ctx.workspace.id)
    .is("deleted_at", null)
    .in("id", assetIds);
  if (findError) return internalFailure("Media asset lookup failed", findError);
  if (rows.length !== assetIds.length) {
    return fail("NOT_FOUND", "One of these files does not exist any more. Reload the page.");
  }

  if (!rows.every((row) => canDeleteMedia(ctx.role, { isOwn: row.uploaded_by === ctx.user.id }))) {
    return fail("FORBIDDEN", "With your role you can delete only the files you uploaded.");
  }

  let usage;
  try {
    usage = await fetchMediaUsage(ctx, assetIds);
  } catch {
    return fail("INTERNAL", "Something went wrong on our side. Try again in a moment.");
  }
  const blockers = findDeleteBlockers(assetIds, usage);
  if (blockers.length > 0) {
    const names = new Map(rows.map((row) => [row.id, row.file_name]));
    return fail("CONFLICT", deleteBlockedMessage(blockers, names));
  }

  const { data: deleted, error } = await ctx.supabase
    .from("media_assets")
    .update({ deleted_at: new Date().toISOString() })
    .eq("workspace_id", ctx.workspace.id)
    .is("deleted_at", null)
    .in("id", assetIds)
    .select("id");
  if (error) return internalFailure("Media assets could not be deleted", error);
  if (deleted.length === 0) return fail("CONFLICT", "The files could not be deleted. Reload and try again.");

  const deletedIds = new Set(deleted.map((row) => row.id));
  for (const row of rows) {
    if (!deletedIds.has(row.id)) continue;
    await logActivity(
      ctx,
      "media.deleted",
      { type: "media_asset", id: row.id },
      { file_name: row.file_name, size_bytes: row.size_bytes },
    );
  }
  revalidatePath(mediaPath(ctx));

  if (deleted.length !== assetIds.length) {
    return fail("CONFLICT", "Some files could not be deleted. Reload the page to see what is left.");
  }
  return ok();
}

/**
 * One page of the library for the picker dialog in the composer. A read: it changes nothing
 * and is not audited. Preview URLs are signed for a short time.
 */
export async function listMediaPickerAction(input: ListMediaPickerInput): Promise<ActionResult<Page<MediaAssetDto>>> {
  const auth = await authorizeAction<Page<MediaAssetDto>>(workspaceSlugOf(input), "workspace.read");
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const parsed = listMediaPickerSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);

  try {
    return ok(await fetchMediaPage(ctx, parsed.data.filters ?? {}, { cursor: parsed.data.cursor }));
  } catch {
    return fail("INTERNAL", "The media library could not be loaded. Try again in a moment.");
  }
}
