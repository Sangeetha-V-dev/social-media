import "server-only";

import { fetchMediaAssetsByIds } from "@/features/media/queries";
import type { WorkspaceContext } from "@/lib/dal/workspace";
import type { Json } from "@/types/database.types";

import { fetchPost, fetchPublishTargets } from "./queries";
import { POST_STATUSES, type PostStatus, type PostValidationDto, type PublishTargetDto } from "./types";
import { sanitizePlatformOptions, validateTargets, type ValidationTarget } from "./validation";

/**
 * Database steps shared by the post Server Actions. Everything here runs with the caller's
 * session (Row Level Security applies) and is given the workspace of the verified membership.
 */

export type StoreContext = Pick<WorkspaceContext, "supabase" | "workspace" | "user">;

type StoreError = { code?: string | null; message?: string | null };

/** The draft after Zod parsing, as every write and the validation use it. */
export type ParsedDraft = {
  content: string;
  linkUrl: string | null;
  variants: Array<{ accountId: string; content: string | null; platformOptions: Record<string, unknown> }>;
  media: Array<{ assetId: string; altText: string | null; variantAccountId: string | null }>;
};

export type PostRow = {
  id: string;
  authorId: string | null;
  status: PostStatus;
  title: string | null;
  updatedAt: string;
};

/** The post row, only when it belongs to the caller's workspace and is not deleted. */
export async function loadPostRow(
  ctx: StoreContext,
  postId: string,
): Promise<{ post: PostRow | null; error: StoreError | null }> {
  const { data, error } = await ctx.supabase
    .from("posts")
    .select("id, author_id, status, title, updated_at")
    .eq("id", postId)
    .eq("workspace_id", ctx.workspace.id)
    .is("deleted_at", null)
    .maybeSingle();
  if (error) return { post: null, error };
  if (!data || !(POST_STATUSES as readonly string[]).includes(data.status)) return { post: null, error: null };
  return {
    post: {
      id: data.id,
      authorId: data.author_id,
      status: data.status as PostStatus,
      title: data.title,
      updatedAt: data.updated_at,
    },
    error: null,
  };
}

/** Position of each file inside its scope (all variants, or one account), in array order. */
export function assignMediaPositions<T extends { variantAccountId: string | null }>(
  media: readonly T[],
): Array<T & { position: number }> {
  const next = new Map<string, number>();
  return media.map((item) => {
    const scope = item.variantAccountId ?? "";
    const position = next.get(scope) ?? 0;
    next.set(scope, position + 1);
    return { ...item, position };
  });
}

/** Per-platform clean-up of the options of every variant. Variants of unknown accounts are dropped. */
export function cleanVariants(
  variants: ParsedDraft["variants"],
  accounts: readonly PublishTargetDto[],
): Array<{ accountId: string; content: string | null; platformOptions: Record<string, Json> }> {
  const byId = new Map(accounts.map((account) => [account.accountId, account]));
  const cleaned: Array<{ accountId: string; content: string | null; platformOptions: Record<string, Json> }> = [];
  for (const variant of variants) {
    const account = byId.get(variant.accountId);
    if (!account) continue;
    cleaned.push({
      accountId: variant.accountId,
      // A variant text equal to nothing is "follow the base text", not "publish nothing".
      content: variant.content,
      platformOptions: sanitizePlatformOptions(account.platform, variant.platformOptions),
    });
  }
  return cleaned;
}

/**
 * Validates a draft against every selected account. Account and file facts come from the
 * database, never from the browser: the draft only says which ids and which text.
 */
export async function validateDraft(ctx: StoreContext, draft: ParsedDraft): Promise<PostValidationDto> {
  const [accounts, assets] = await Promise.all([
    fetchPublishTargets(ctx, { includeDisconnected: true, accountIds: draft.variants.map((variant) => variant.accountId) }),
    fetchMediaAssetsByIds(
      ctx,
      draft.media.map((item) => item.assetId),
      { withPreviewUrls: false },
    ),
  ]);
  const accountsById = new Map(accounts.map((account) => [account.accountId, account]));
  const assetsById = new Map(assets.map((asset) => [asset.id, asset]));

  const targets: ValidationTarget[] = [];
  const unknownAccounts: string[] = [];
  for (const variant of draft.variants) {
    const account = accountsById.get(variant.accountId);
    if (!account) {
      unknownAccounts.push(variant.accountId);
      continue;
    }
    const media = draft.media
      .filter((item) => item.variantAccountId === null || item.variantAccountId === variant.accountId)
      .flatMap((item) => {
        const asset = assetsById.get(item.assetId);
        if (!asset) return [];
        return [
          {
            assetId: asset.id,
            kind: asset.kind,
            mimeType: asset.mimeType,
            sizeBytes: asset.sizeBytes,
            width: asset.width,
            height: asset.height,
            durationMs: asset.durationMs,
            altText: item.altText ?? asset.altText,
          },
        ];
      });
    targets.push({
      accountId: account.accountId,
      platform: account.platform,
      accountName: account.displayName,
      accountStatus: account.status,
      text: variant.content ?? draft.content,
      linkUrl: draft.linkUrl,
      media,
      options: sanitizePlatformOptions(account.platform, variant.platformOptions),
    });
  }

  const validation = validateTargets(targets);
  if (unknownAccounts.length > 0) {
    validation.postIssues.push({
      code: "account_unknown",
      field: "accounts",
      message: "One of the selected accounts is not connected to this workspace any more. Remove it from the post.",
      severity: "error",
    });
    validation.hasErrors = true;
  }
  const missingFiles = draft.media.filter((item) => !assetsById.has(item.assetId)).length;
  if (missingFiles > 0) {
    validation.postIssues.push({
      code: "media_unknown",
      field: "media",
      message:
        missingFiles === 1
          ? "One attached file was deleted from the library. Remove it from the post."
          : `${missingFiles} attached files were deleted from the library. Remove them from the post.`,
      severity: "error",
    });
    validation.hasErrors = true;
  }
  return validation;
}

/** Validates a post as it is stored. Null when the post does not exist in the workspace. */
export async function validateStoredPost(ctx: StoreContext, postId: string): Promise<PostValidationDto | null> {
  const post = await fetchPost(ctx, postId, new Map(), { withPreviewUrls: false });
  if (!post) return null;
  return validateDraft(ctx, {
    content: post.content,
    linkUrl: post.linkUrl,
    variants: post.variants.map((variant) => ({
      accountId: variant.accountId,
      content: variant.content,
      platformOptions: variant.platformOptions,
    })),
    media: post.media.map((item) => ({
      assetId: item.assetId,
      altText: item.altText,
      variantAccountId: item.variantAccountId,
    })),
  });
}
