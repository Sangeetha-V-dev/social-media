import { z } from "zod";

import { cursorSchema, httpUrlSchema, uuidSchema, workspaceSlugSchema } from "@/lib/validations/common";

import { POST_TABS } from "./types";

/** Zod schemas of the posts feature. Client-safe; the server always validates again. */

export const POST_LIMITS = {
  /** Above the longest platform limit (Facebook, 63,206); each adapter checks its own. */
  maxContentLength: 70_000,
  maxTitleLength: 200,
  maxCampaignLabelLength: 100,
  maxVariants: 20,
  maxMedia: 30,
  maxAltTextLength: 4_500,
  maxOptionsJsonLength: 10_000,
  maxRejectReasonLength: 500,
} as const;

const contentSchema = z
  .string()
  .max(POST_LIMITS.maxContentLength, `Use at most ${POST_LIMITS.maxContentLength.toLocaleString("en-US")} characters`);

/** Empty text means "no link". */
const linkUrlSchema = z
  .union([z.literal(""), httpUrlSchema])
  .nullish()
  .transform((value) => (value ? value : null));

const optionalText = (max: number, label: string) =>
  z
    .string()
    .trim()
    .max(max, `Use at most ${max} characters for the ${label}`)
    .nullish()
    .transform((value) => (value ? value : null));

/** Any JSON object, bounded. The per-platform shape is applied on the server (validation.ts). */
const platformOptionsSchema = z
  .record(z.string().max(60), z.unknown())
  .refine((value) => {
    try {
      return JSON.stringify(value).length <= POST_LIMITS.maxOptionsJsonLength;
    } catch {
      return false;
    }
  }, "The platform options are too large")
  .default({});

export const variantInputSchema = z.object({
  accountId: uuidSchema,
  /** Null or missing = use the base text. */
  content: contentSchema.nullish().transform((value) => value ?? null),
  platformOptions: platformOptionsSchema,
});

export const mediaInputSchema = z.object({
  assetId: uuidSchema,
  position: z.number().int().min(0).max(99).optional(),
  altText: optionalText(POST_LIMITS.maxAltTextLength, "alt text"),
  /** Set to attach the file to one variant only. */
  variantAccountId: uuidSchema.nullish().transform((value) => value ?? null),
});

const draftShape = {
  title: optionalText(POST_LIMITS.maxTitleLength, "title"),
  content: contentSchema.default(""),
  linkUrl: linkUrlSchema,
  campaignLabel: optionalText(POST_LIMITS.maxCampaignLabelLength, "campaign label"),
  variants: z.array(variantInputSchema).max(POST_LIMITS.maxVariants, "Too many accounts").default([]),
  media: z.array(mediaInputSchema).max(POST_LIMITS.maxMedia, `Attach at most ${POST_LIMITS.maxMedia} files`).default([]),
};

type DraftShapeValue = {
  variants: Array<{ accountId: string }>;
  media: Array<{ assetId: string; variantAccountId: string | null }>;
};

function checkDraft(value: DraftShapeValue, ctx: z.RefinementCtx) {
  const accounts = new Set<string>();
  value.variants.forEach((variant, index) => {
    if (accounts.has(variant.accountId)) {
      ctx.addIssue({ code: "custom", path: ["variants", index, "accountId"], message: "Each account can be selected once" });
    }
    accounts.add(variant.accountId);
  });

  const seen = new Set<string>();
  value.media.forEach((item, index) => {
    if (item.variantAccountId && !accounts.has(item.variantAccountId)) {
      ctx.addIssue({
        code: "custom",
        path: ["media", index, "variantAccountId"],
        message: "A file is attached to an account that is not selected",
      });
    }
    const key = `${item.variantAccountId ?? ""}:${item.assetId}`;
    if (seen.has(key)) {
      ctx.addIssue({ code: "custom", path: ["media", index, "assetId"], message: "The same file is attached twice" });
    }
    seen.add(key);
  });
}

export const createPostSchema = z
  .object({
    workspaceSlug: workspaceSlugSchema,
    ...draftShape,
    source: z.enum(["manual", "ai"]).default("manual"),
    aiGenerationId: uuidSchema.optional(),
  })
  .superRefine(checkDraft);

export type CreatePostInput = z.input<typeof createPostSchema>;
export type PostDraftInput = Omit<CreatePostInput, "workspaceSlug" | "source" | "aiGenerationId">;

export const updatePostSchema = z
  .object({
    workspaceSlug: workspaceSlugSchema,
    postId: uuidSchema,
    ...draftShape,
    /**
     * `updatedAt` of the version the editor loaded. When the post changed since then the
     * save is refused with `CONFLICT` instead of overwriting the other change.
     */
    expectedUpdatedAt: z.string().min(10).max(40).optional(),
    /** True for a background save while typing. Changes nothing about the checks. */
    autosave: z.boolean().default(false),
  })
  .superRefine(checkDraft);

export type UpdatePostInput = z.input<typeof updatePostSchema>;

/** Live validation of what is in the editor, saved or not. */
export const validatePostSchema = z
  .object({
    workspaceSlug: workspaceSlugSchema,
    content: draftShape.content,
    linkUrl: z.string().max(2048).nullish().transform((value) => (value ? value.trim() || null : null)),
    variants: draftShape.variants,
    media: draftShape.media,
  })
  .superRefine(checkDraft);

export type ValidatePostInput = z.input<typeof validatePostSchema>;

export const postIdSchema = z.object({
  workspaceSlug: workspaceSlugSchema,
  postId: uuidSchema,
});

export type PostIdInput = z.input<typeof postIdSchema>;

/**
 * `updatedAt` of the version the reviewer looked at. Required for a decision about a post:
 * when the post, one of its variants or its media changed since then, the decision is refused
 * with `CONFLICT` instead of applying to content the reviewer never saw.
 */
const reviewedVersionSchema = z
  .string("Reload the page and review the post again")
  .min(10, "Reload the page and review the post again")
  .max(40, "Reload the page and review the post again");

export const approvePostSchema = postIdSchema.extend({
  expectedUpdatedAt: reviewedVersionSchema,
});

export type ApprovePostInput = z.input<typeof approvePostSchema>;

export const rejectPostSchema = postIdSchema.extend({
  expectedUpdatedAt: reviewedVersionSchema,
  reason: z
    .string()
    .trim()
    .min(1, "Say what should change so the author can fix it")
    .max(POST_LIMITS.maxRejectReasonLength, `Use at most ${POST_LIMITS.maxRejectReasonLength} characters`),
});

export type RejectPostInput = z.input<typeof rejectPostSchema>;

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date as YYYY-MM-DD");

/** Filters of the posts list as they arrive in the URL. Unknown values are dropped, not refused. */
export const postFiltersSchema = z.object({
  tab: z.enum(POST_TABS).optional().catch(undefined),
  accountId: uuidSchema.optional().catch(undefined),
  authorId: uuidSchema.optional().catch(undefined),
  search: z.string().trim().max(100).optional().catch(undefined),
  from: dateSchema.optional().catch(undefined),
  to: dateSchema.optional().catch(undefined),
});

export const postCursorSchema = cursorSchema.optional().catch(undefined);
