import { z } from "zod";

import { PLATFORM_IDS } from "@/config/platforms";
import { uuidSchema, workspaceSlugSchema } from "@/lib/validations/common";

/** Zod schemas of the social accounts feature. Types are inferred from them. */

export const platformSchema = z.enum(PLATFORM_IDS, "Choose a platform.");

export const startConnectSchema = z.object({
  workspaceSlug: workspaceSlugSchema,
  platform: platformSchema,
  /** Set when reconnecting an account that already exists in the workspace. */
  reconnectAccountId: uuidSchema.optional(),
});
export type StartConnectInput = z.input<typeof startConnectSchema>;

/** The platform's own id of a Page, channel or profile. Opaque text, never used in SQL or a URL. */
const externalAccountIdSchema = z
  .string()
  .min(1, "Invalid account")
  .max(200, "Invalid account")
  .regex(/^[\w:.@-]+$/, "Invalid account");

export const MAX_SELECTED_ACCOUNTS = 25;

export const completeAccountSelectionSchema = z.object({
  workspaceSlug: workspaceSlugSchema,
  /** Id of the pending connection (the consumed `oauth_states` row). Not the OAuth state value. */
  stateId: uuidSchema,
  externalAccountIds: z
    .array(externalAccountIdSchema)
    .min(1, "Choose at least one account.")
    .max(MAX_SELECTED_ACCOUNTS, `Choose at most ${MAX_SELECTED_ACCOUNTS} accounts at a time.`)
    .refine((ids) => new Set(ids).size === ids.length, "Each account can be chosen once."),
});
export type CompleteAccountSelectionInput = z.input<typeof completeAccountSelectionSchema>;

export const cancelAccountSelectionSchema = z.object({
  workspaceSlug: workspaceSlugSchema,
  stateId: uuidSchema,
});
export type CancelAccountSelectionInput = z.input<typeof cancelAccountSelectionSchema>;

export const disconnectAccountSchema = z.object({
  workspaceSlug: workspaceSlugSchema,
  accountId: uuidSchema,
});
export type DisconnectAccountInput = z.input<typeof disconnectAccountSchema>;

export const DISPLAY_NAME_MAX_LENGTH = 100;

export const renameAccountSchema = z.object({
  workspaceSlug: workspaceSlugSchema,
  accountId: uuidSchema,
  displayName: z
    .string()
    .trim()
    .min(1, "Enter a name.")
    .max(DISPLAY_NAME_MAX_LENGTH, `Use at most ${DISPLAY_NAME_MAX_LENGTH} characters.`),
});
export type RenameAccountInput = z.input<typeof renameAccountSchema>;

/**
 * Query of `GET /api/social/[platform]/callback`. Platforms send `code` + `state` on success
 * and `error` (+ `error_description` / `error_reason`) when the person cancels.
 */
export const oauthCallbackQuerySchema = z
  .object({
    state: z.string().min(20).max(512),
    code: z.string().min(1).max(4096).optional(),
    error: z.string().min(1).max(200).optional(),
  })
  .refine((query) => query.code !== undefined || query.error !== undefined, "Missing code");
export type OAuthCallbackQuery = z.output<typeof oauthCallbackQuerySchema>;

/** `social_accounts.capabilities` as written by the connect flow. */
export const accountCapabilitiesSchema = z.object({
  publish: z.object({
    text: z.boolean(),
    image: z.boolean(),
    video: z.boolean(),
    carousel: z.boolean(),
    story: z.boolean(),
    poll: z.boolean(),
    link: z.boolean(),
  }),
  comments: z.object({ read: z.boolean(), reply: z.boolean(), hide: z.boolean(), delete: z.boolean() }),
  messaging: z.object({ read: z.boolean(), send: z.boolean(), replyWindowHours: z.number().nullable() }),
  analytics: z.object({ account: z.boolean(), post: z.boolean() }),
  webhooks: z.boolean(),
  limits: z.object({
    maxTextLength: z.number(),
    maxMedia: z.number(),
    maxHashtags: z.number().optional(),
  }),
});

/**
 * Confirmation code of a Meta data-deletion request: 16 lower-case hex characters, made by
 * the callback route. The public status page shows a `?code=` value only when it has this shape.
 */
export const metaConfirmationCodeSchema = z.string().regex(/^[0-9a-f]{16}$/);

/** Form field of the Meta data-deletion callback. */
export const metaDataDeletionSchema = z.object({
  signed_request: z.string().min(10).max(8192),
});
