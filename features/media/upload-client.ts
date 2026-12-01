import { clientEnv } from "@/config/env.client";
import { createClient } from "@/lib/supabase/client";

import { completeUploadAction, createUploadAction } from "./actions";
import { tusUpload } from "./tus";
import type { MediaAssetDto, UploadTargetDto } from "./types";
import { RESUMABLE_THRESHOLD_BYTES, checkUploadCandidate, kindForMimeType } from "./upload-rules";

/**
 * Browser side of an upload: reserve → send the file straight to Supabase Storage → confirm.
 * The file never passes through a Next.js function.
 */

export type MediaMeasurements = { width: number | null; height: number | null; durationMs: number | null };

const NO_MEASUREMENTS: MediaMeasurements = { width: null, height: null, durationMs: null };
const MEASURE_TIMEOUT_MS = 8000;

/** Reads width, height and duration in the browser. Display hints only; all null when unreadable. */
export function measureMedia(file: File): Promise<MediaMeasurements> {
  const kind = kindForMimeType(file.type);
  if (kind !== "image" && kind !== "gif" && kind !== "video") return Promise.resolve(NO_MEASUREMENTS);
  if (typeof URL.createObjectURL !== "function") return Promise.resolve(NO_MEASUREMENTS);

  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    let settled = false;
    const finish = (value: MediaMeasurements) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      URL.revokeObjectURL(url);
      resolve(value);
    };
    const timer = setTimeout(() => finish(NO_MEASUREMENTS), MEASURE_TIMEOUT_MS);

    if (kind === "video") {
      const video = document.createElement("video");
      video.preload = "metadata";
      video.muted = true;
      video.onloadedmetadata = () =>
        finish({
          width: video.videoWidth || null,
          height: video.videoHeight || null,
          durationMs: Number.isFinite(video.duration) ? Math.round(video.duration * 1000) : null,
        });
      video.onerror = () => finish(NO_MEASUREMENTS);
      video.src = url;
      return;
    }

    const image = new Image();
    image.onload = () =>
      finish({ width: image.naturalWidth || null, height: image.naturalHeight || null, durationMs: null });
    image.onerror = () => finish(NO_MEASUREMENTS);
    image.src = url;
  });
}

export class UploadFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UploadFailure";
  }
}

/** Sends the bytes to Storage with the method the server chose. */
export async function sendToStorage(
  file: File,
  target: UploadTargetDto,
  onProgress: (fraction: number | null) => void,
  signal?: AbortSignal,
): Promise<void> {
  const supabase = createClient();

  if (target.method === "signed") {
    if (!target.signedUploadToken) throw new UploadFailure("The upload could not be started. Try again.");
    // A single request: the browser reports no progress for it, so the bar is indeterminate.
    onProgress(null);
    const { error } = await supabase.storage
      .from(target.bucket)
      .uploadToSignedUrl(target.path, target.signedUploadToken, file, { contentType: file.type });
    if (error) throw new UploadFailure("The file could not be uploaded. Check your connection and try again.");
    onProgress(1);
    return;
  }

  // Resumable uploads are authorised by the user session; the storage policy decides.
  const { data } = await supabase.auth.getSession();
  const accessToken = data.session?.access_token;
  if (!accessToken) throw new UploadFailure("Your session has ended. Sign in again and retry the upload.");

  try {
    await tusUpload({
      endpoint: `${clientEnv.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/upload/resumable`,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        apikey: clientEnv.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
        "x-upsert": "false",
      },
      file,
      metadata: {
        bucketName: target.bucket,
        objectName: target.path,
        contentType: file.type,
        cacheControl: "3600",
      },
      chunkSize: RESUMABLE_THRESHOLD_BYTES,
      onProgress: (uploaded, total) => onProgress(total > 0 ? uploaded / total : null),
      signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new UploadFailure("The file could not be uploaded. Check your connection and try again.");
  }
}

export type UploadOptions = {
  workspaceSlug: string;
  folder?: string;
  /** `null` while the amount sent is not known. */
  onProgress?: (fraction: number | null) => void;
  signal?: AbortSignal;
};

/** The whole flow for one file. Throws `UploadFailure` with a message for the user. */
export async function uploadMediaFile(file: File, options: UploadOptions): Promise<MediaAssetDto> {
  const check = checkUploadCandidate({ mimeType: file.type, sizeBytes: file.size });
  if (!check.ok) throw new UploadFailure(check.message);

  const [measurements, reserved] = await Promise.all([
    measureMedia(file),
    createUploadAction({
      workspaceSlug: options.workspaceSlug,
      fileName: file.name.slice(-120),
      mimeType: file.type,
      sizeBytes: file.size,
      folder: options.folder,
    }),
  ]);
  if (!reserved.ok) throw new UploadFailure(reserved.error.message);

  await sendToStorage(file, reserved.data, options.onProgress ?? (() => {}), options.signal);

  const completed = await completeUploadAction({
    workspaceSlug: options.workspaceSlug,
    assetId: reserved.data.assetId,
    width: measurements.width,
    height: measurements.height,
    durationMs: measurements.durationMs,
  });
  if (!completed.ok) throw new UploadFailure(completed.error.message);
  return completed.data;
}
