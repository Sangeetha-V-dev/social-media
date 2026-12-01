import { z } from "zod";

import { cursorSchema, pageLimitSchema, uuidSchema, workspaceSlugSchema } from "@/lib/validations/common";

import { MEDIA_KINDS } from "./types";
import {
  MAX_ALT_TEXT_LENGTH,
  MAX_FILE_BYTES,
  MAX_FILE_NAME_LENGTH,
  MAX_FOLDER_LENGTH,
  MAX_TAG_LENGTH,
  MAX_TAGS,
  checkUploadCandidate,
  normalizeFolder,
  normalizeTags,
} from "./upload-rules";

/** Zod schemas of the media feature. Client-safe; the server always validates again. */

const fileNameSchema = z
  .string()
  .trim()
  .min(1, "The file needs a name")
  .max(MAX_FILE_NAME_LENGTH, `Use a file name of at most ${MAX_FILE_NAME_LENGTH} characters`)
  .refine((value) => !/[\\/\u0000-\u001f]/.test(value), "The file name contains characters that are not allowed");

export const createUploadSchema = z
  .object({
    workspaceSlug: workspaceSlugSchema,
    fileName: fileNameSchema,
    mimeType: z.string().trim().toLowerCase().min(1).max(100),
    sizeBytes: z.number().int().positive("This file is empty").max(MAX_FILE_BYTES, "This file is too large"),
    folder: z.string().max(MAX_FOLDER_LENGTH).optional(),
  })
  .superRefine((value, ctx) => {
    const check = checkUploadCandidate(value);
    if (!check.ok) {
      ctx.addIssue({
        code: "custom",
        path: [check.reason === "type" ? "mimeType" : "sizeBytes"],
        message: check.message,
      });
    }
  });

export type CreateUploadInput = z.input<typeof createUploadSchema>;

/** Width, height and duration are display hints read by the browser; size and type are not accepted here. */
export const completeUploadSchema = z.object({
  workspaceSlug: workspaceSlugSchema,
  assetId: uuidSchema,
  width: z.number().int().positive().max(100_000).nullish(),
  height: z.number().int().positive().max(100_000).nullish(),
  durationMs: z.number().int().nonnegative().max(24 * 60 * 60 * 1000).nullish(),
});

export type CompleteUploadInput = z.input<typeof completeUploadSchema>;

const folderSchema = z
  .string()
  .max(MAX_FOLDER_LENGTH, `Use a folder path of at most ${MAX_FOLDER_LENGTH} characters`)
  .transform(normalizeFolder);

const tagsSchema = z
  .array(z.string().max(MAX_TAG_LENGTH + 1, `A tag can have at most ${MAX_TAG_LENGTH} characters`))
  .max(MAX_TAGS * 2)
  .transform(normalizeTags)
  .refine((tags) => tags.length <= MAX_TAGS, `Use at most ${MAX_TAGS} tags`)
  .refine((tags) => tags.every((tag) => tag.length <= MAX_TAG_LENGTH), `A tag can have at most ${MAX_TAG_LENGTH} characters`);

export const updateMediaAssetSchema = z.object({
  workspaceSlug: workspaceSlugSchema,
  assetId: uuidSchema,
  altText: z
    .string()
    .trim()
    .max(MAX_ALT_TEXT_LENGTH, `Use at most ${MAX_ALT_TEXT_LENGTH} characters`)
    .optional(),
  folder: folderSchema.optional(),
  tags: tagsSchema.optional(),
});

export type UpdateMediaAssetInput = z.input<typeof updateMediaAssetSchema>;

export const deleteMediaAssetSchema = z.object({
  workspaceSlug: workspaceSlugSchema,
  assetIds: z.array(uuidSchema).min(1, "Choose at least one file").max(50, "Delete at most 50 files at a time"),
});

export type DeleteMediaAssetInput = z.input<typeof deleteMediaAssetSchema>;

/** Filters as they arrive in the URL (`searchParams`) or from the picker. Unknown values are dropped. */
export const mediaFiltersSchema = z.object({
  search: z.string().trim().max(100).optional().catch(undefined),
  kind: z.enum(MEDIA_KINDS).optional().catch(undefined),
  folder: z.string().max(MAX_FOLDER_LENGTH).transform(normalizeFolder).optional().catch(undefined),
  tag: z.string().trim().toLowerCase().max(MAX_TAG_LENGTH).optional().catch(undefined),
});

export const mediaPageSchema = z.object({
  cursor: cursorSchema.optional().catch(undefined),
  limit: pageLimitSchema.catch(24),
});

export const listMediaPickerSchema = z.object({
  workspaceSlug: workspaceSlugSchema,
  filters: mediaFiltersSchema.optional(),
  cursor: cursorSchema.optional(),
});

export type ListMediaPickerInput = z.input<typeof listMediaPickerSchema>;
