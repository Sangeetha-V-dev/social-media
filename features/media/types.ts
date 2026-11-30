/** Types of the media library. Pure and client-safe. */

export const MEDIA_KINDS = ["image", "video", "gif", "document"] as const;
export type MediaKind = (typeof MEDIA_KINDS)[number];

export const MEDIA_STATUSES = ["uploading", "ready", "failed"] as const;
export type MediaStatus = (typeof MEDIA_STATUSES)[number];

export type MediaAssetDto = {
  id: string;
  fileName: string;
  mimeType: string;
  kind: MediaKind;
  sizeBytes: number;
  /** Null when the browser could not read it at upload time. */
  width: number | null;
  height: number | null;
  durationMs: number | null;
  altText: string | null;
  /** Always starts with `/`. The root folder is `/`. */
  folder: string;
  tags: string[];
  status: MediaStatus;
  uploadedBy: string | null;
  /** True for an asset the signed-in user uploaded. */
  isOwn: boolean;
  /** ISO timestamp. */
  createdAt: string;
  /**
   * Short-lived signed URL of the file in the private bucket, or null when it could not be
   * signed. Never store it: it expires (see `PREVIEW_URL_TTL_SECONDS`).
   */
  previewUrl: string | null;
};

export type MediaFilters = {
  search?: string;
  kind?: MediaKind;
  folder?: string;
  tag?: string;
};

/** Folders and tags in use, for the filter controls. */
export type MediaFacetsDto = {
  folders: string[];
  tags: string[];
};

/** One post that uses an asset ("used in"). */
export type MediaUsageDto = {
  postId: string;
  title: string | null;
  /** First characters of the post text, for posts without a title. */
  excerpt: string;
  status: string;
  /** ISO timestamp, when the post has a planned time. */
  scheduledAt: string | null;
};

export type StorageUsageDto = {
  usedBytes: number;
  /** Null when the plan has no storage limit. */
  limitBytes: number | null;
  planName: string;
};

/** How the browser must send the file to Storage. */
export type UploadMethod = "signed" | "resumable";

export type UploadTargetDto = {
  assetId: string;
  bucket: string;
  /** `<workspace_id>/<asset_id>/<file_name>` */
  path: string;
  method: UploadMethod;
  /** Token for `uploadToSignedUrl`. Null for a resumable upload, which uses the user session. */
  signedUploadToken: string | null;
};

/** A row the user picked in the media picker, as the composer needs it. */
export type PickedMedia = Pick<
  MediaAssetDto,
  | "id"
  | "fileName"
  | "mimeType"
  | "kind"
  | "sizeBytes"
  | "width"
  | "height"
  | "durationMs"
  | "altText"
  | "previewUrl"
>;
