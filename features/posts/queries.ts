import "server-only";

import { isPlatformId, type PlatformId } from "@/config/platforms";
import { fetchMediaAssetsByIds } from "@/features/media/queries";
import { listWorkspaceMembers } from "@/features/team/queries";
import { can } from "@/lib/dal/permissions";
import { requireWorkspace, type WorkspaceContext } from "@/lib/dal/workspace";
import { logger } from "@/lib/logger";
import { getPlatformCapabilities } from "@/lib/social/capabilities";
import { isPlatformAvailable } from "@/lib/social/registry";
import { zonedDateTimeToUtc } from "@/lib/utils/timezone";
import type { Page } from "@/lib/validations/common";

import { cursorFilter, decodeCursor, encodeCursor } from "./cursor";
import {
  POST_STATUSES,
  POST_TAB_STATUSES,
  POST_TABS,
  VARIANT_STATUSES,
  type PostAuthorDto,
  type PostCountsDto,
  type PostDto,
  type PostFilters,
  type PostListItemDto,
  type PostMediaDto,
  type PostRejectionDto,
  type PostStatus,
  type PostTargetSummaryDto,
  type PostVariantDto,
  type PublishTargetDto,
  type SocialAccountStatus,
  type VariantStatus,
} from "./types";
import { ALT_TEXT_PLATFORMS } from "./validation";

/**
 * Reads of posts. Every query runs with the caller's session (Row Level Security applies)
 * and still filters by the workspace id of the verified membership. Soft-deleted posts are
 * never returned.
 */

export const POSTS_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 100;
const EXCERPT_LENGTH = 140;
/** Upper bound of post ids resolved for the account filter. */
const ACCOUNT_FILTER_LIMIT = 1000;

type PostsContext = Pick<WorkspaceContext, "supabase" | "workspace" | "user">;

const POST_COLUMNS =
  "id, author_id, title, content, link_url, status, scheduled_at, timezone, source, campaign_label, approved_by, approved_at, rejection_reason, rejected_by, rejected_at, published_at, created_at, updated_at";
const ACCOUNT_COLUMNS = "id, platform, display_name, username, avatar_url, status";

const ACCOUNT_STATUSES: readonly SocialAccountStatus[] = [
  "active",
  "expiring_soon",
  "needs_reauth",
  "disconnected",
  "error",
];

function asPostStatus(value: string): PostStatus {
  return (POST_STATUSES as readonly string[]).includes(value) ? (value as PostStatus) : "draft";
}

function asVariantStatus(value: string): VariantStatus {
  return (VARIANT_STATUSES as readonly string[]).includes(value) ? (value as VariantStatus) : "pending";
}

function asSource(value: string): PostDto["source"] {
  return value === "ai" || value === "automation" ? value : "manual";
}

function failRead(event: string, error: { code?: string; message?: string }): never {
  logger.error(event, { code: error.code ?? null, reason: error.message ?? null });
  throw new Error(event);
}

type AccountRow = {
  id: string;
  platform: string;
  display_name: string;
  username: string | null;
  avatar_url: string | null;
  status: string;
};

function toPublishTarget(row: AccountRow): PublishTargetDto | null {
  if (!isPlatformId(row.platform)) return null;
  const platform: PlatformId = row.platform;
  const capabilities = getPlatformCapabilities(platform);
  const available = isPlatformAvailable(platform);
  return {
    accountId: row.id,
    platform,
    displayName: row.display_name,
    username: row.username,
    avatarUrl: row.avatar_url,
    status: (ACCOUNT_STATUSES as readonly string[]).includes(row.status) ? (row.status as SocialAccountStatus) : "error",
    available,
    maxTextLength: capabilities.limits.maxTextLength > 0 ? capabilities.limits.maxTextLength : null,
    maxMedia: capabilities.limits.maxMedia > 0 ? capabilities.limits.maxMedia : null,
    supports: {
      text: capabilities.publish.text,
      image: capabilities.publish.image,
      video: capabilities.publish.video,
      link: capabilities.publish.link,
    },
    supportsAltText: ALT_TEXT_PLATFORMS.includes(platform),
  };
}

/** Accounts of the workspace as publish targets. Disconnected accounts only on request. */
export async function fetchPublishTargets(
  ctx: PostsContext,
  options: { includeDisconnected?: boolean; accountIds?: readonly string[] } = {},
): Promise<PublishTargetDto[]> {
  if (options.accountIds && options.accountIds.length === 0) return [];
  let query = ctx.supabase.from("social_accounts").select(ACCOUNT_COLUMNS).eq("workspace_id", ctx.workspace.id);
  if (!options.includeDisconnected) query = query.neq("status", "disconnected");
  if (options.accountIds) query = query.in("id", [...options.accountIds]);

  const { data, error } = await query.order("platform", { ascending: true }).order("display_name", { ascending: true });
  if (error) failRead("Social accounts could not be read", error);
  return data.map(toPublishTarget).filter((target): target is PublishTargetDto => target !== null);
}

/**
 * Accounts the composer can address: every connected account of the workspace that is not
 * disconnected. An account that needs reconnecting is listed (a draft can be written for it)
 * and marked by its status.
 */
export async function listComposerTargets(workspaceSlug: string): Promise<PublishTargetDto[]> {
  const ctx = await requireWorkspace(workspaceSlug);
  return fetchPublishTargets(ctx);
}

async function authorsBySlug(workspaceSlug: string): Promise<Map<string, PostAuthorDto>> {
  const members = await listWorkspaceMembers(workspaceSlug);
  return new Map(
    members.map((member) => [member.userId, { id: member.userId, name: member.fullName, avatarUrl: member.avatarUrl }]),
  );
}

function authorOf(authors: ReadonlyMap<string, PostAuthorDto>, id: string | null): PostAuthorDto | null {
  if (!id) return null;
  // Someone who left the workspace: the id is kept, the name is no longer readable.
  return authors.get(id) ?? { id, name: null, avatarUrl: null };
}

/** Characters with a meaning in a PostgREST pattern or filter list are replaced by a space. */
function likeTerm(search: string): string {
  return search.replace(/[%_\\,()"*]/g, " ").trim();
}

function dayStartUtc(date: string, timezone: string, addDays = 0): string | null {
  try {
    const instant = zonedDateTimeToUtc(date, "00:00", timezone).instant;
    if (addDays === 0) return instant.toISOString();
    const next = new Date(`${date}T00:00:00Z`);
    next.setUTCDate(next.getUTCDate() + addDays);
    return zonedDateTimeToUtc(next.toISOString().slice(0, 10), "00:00", timezone).instant.toISOString();
  } catch {
    return null;
  }
}

/** Post ids that have a variant for one account, or null when the filter is not set. */
async function postIdsForAccount(ctx: PostsContext, accountId: string | undefined): Promise<string[] | null> {
  if (!accountId) return null;
  const { data, error } = await ctx.supabase
    .from("post_variants")
    .select("post_id")
    .eq("workspace_id", ctx.workspace.id)
    .eq("social_account_id", accountId)
    .order("created_at", { ascending: false })
    .limit(ACCOUNT_FILTER_LIMIT);
  if (error) failRead("Post variants could not be read", error);
  return [...new Set(data.map((row) => row.post_id))];
}

type ResolvedFilters = {
  statuses: readonly PostStatus[] | null;
  postIds: string[] | null;
  authorId?: string;
  term: string;
  fromUtc: string | null;
  toUtc: string | null;
};

async function resolveFilters(ctx: PostsContext, filters: PostFilters): Promise<ResolvedFilters> {
  return {
    statuses: POST_TAB_STATUSES[filters.tab ?? "all"],
    postIds: await postIdsForAccount(ctx, filters.accountId),
    authorId: filters.authorId,
    term: filters.search ? likeTerm(filters.search) : "",
    fromUtc: filters.from ? dayStartUtc(filters.from, ctx.workspace.timezone) : null,
    toUtc: filters.to ? dayStartUtc(filters.to, ctx.workspace.timezone, 1) : null,
  };
}

/** One page of posts, newest first (keyset on `created_at`, `id`). */
export async function fetchPostsPage(
  ctx: PostsContext,
  authors: ReadonlyMap<string, PostAuthorDto>,
  filters: PostFilters = {},
  page: { cursor?: string; limit?: number } = {},
): Promise<Page<PostListItemDto>> {
  const limit = Math.min(Math.max(page.limit ?? POSTS_PAGE_SIZE, 1), MAX_PAGE_SIZE);
  const resolved = await resolveFilters(ctx, filters);
  if (resolved.postIds && resolved.postIds.length === 0) return { items: [], nextCursor: null };

  let query = ctx.supabase
    .from("posts")
    .select(POST_COLUMNS)
    .eq("workspace_id", ctx.workspace.id)
    .is("deleted_at", null);
  if (resolved.statuses) query = query.in("status", [...resolved.statuses]);
  if (resolved.postIds) query = query.in("id", resolved.postIds);
  if (resolved.authorId) query = query.eq("author_id", resolved.authorId);
  if (resolved.term) query = query.or(`title.ilike."%${resolved.term}%",content.ilike."%${resolved.term}%"`);
  if (resolved.fromUtc) query = query.gte("created_at", resolved.fromUtc);
  if (resolved.toUtc) query = query.lt("created_at", resolved.toUtc);

  const cursor = decodeCursor(page.cursor);
  if (cursor) query = query.or(cursorFilter(cursor));

  const { data, error } = await query
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit + 1);
  if (error) failRead("Posts could not be listed", error);

  const rows = data.slice(0, limit);
  const last = rows.at(-1);
  const targets = await fetchTargetSummaries(
    ctx,
    rows.map((row) => row.id),
  );

  return {
    items: rows.map((row) => ({
      id: row.id,
      title: row.title,
      excerpt: row.content.length > EXCERPT_LENGTH ? `${row.content.slice(0, EXCERPT_LENGTH)}…` : row.content,
      status: asPostStatus(row.status),
      author: authorOf(authors, row.author_id),
      isOwn: row.author_id === ctx.user.id,
      targets: targets.get(row.id) ?? [],
      scheduledAt: row.scheduled_at,
      publishedAt: row.published_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    })),
    nextCursor: data.length > limit && last ? encodeCursor({ createdAt: last.created_at, id: last.id }) : null,
  };
}

async function fetchTargetSummaries(
  ctx: PostsContext,
  postIds: readonly string[],
): Promise<Map<string, PostTargetSummaryDto[]>> {
  const byPost = new Map<string, PostTargetSummaryDto[]>();
  if (postIds.length === 0) return byPost;

  const { data: variants, error } = await ctx.supabase
    .from("post_variants")
    .select("id, post_id, social_account_id, platform, status, created_at")
    .eq("workspace_id", ctx.workspace.id)
    .in("post_id", [...postIds])
    .order("created_at", { ascending: true });
  if (error) failRead("Post variants could not be read", error);

  const accounts = await fetchPublishTargets(ctx, {
    includeDisconnected: true,
    accountIds: [...new Set(variants.map((variant) => variant.social_account_id))],
  });
  const accountNames = new Map(accounts.map((account) => [account.accountId, account.displayName]));

  for (const variant of variants) {
    if (!isPlatformId(variant.platform)) continue;
    const list = byPost.get(variant.post_id) ?? [];
    list.push({
      variantId: variant.id,
      accountId: variant.social_account_id,
      platform: variant.platform,
      accountName: accountNames.get(variant.social_account_id) ?? null,
      status: asVariantStatus(variant.status),
    });
    byPost.set(variant.post_id, list);
  }
  return byPost;
}

/**
 * One page of the posts list with the given filters. Keyset pagination: pass the
 * `nextCursor` of the previous page. Not-found for non-members.
 */
export async function listPosts(
  workspaceSlug: string,
  filters: PostFilters = {},
  cursor?: string,
): Promise<Page<PostListItemDto>> {
  const ctx = await requireWorkspace(workspaceSlug);
  const authors = await authorsBySlug(workspaceSlug);
  return fetchPostsPage(ctx, authors, filters, { cursor });
}

/**
 * Number of posts per tab of the list. The other filters (account, author, search, dates)
 * apply to every count, so the numbers match what each tab shows.
 */
export async function countPostsByStatus(
  workspaceSlug: string,
  filters: Omit<PostFilters, "tab"> = {},
): Promise<PostCountsDto> {
  const ctx = await requireWorkspace(workspaceSlug);
  const resolved = await resolveFilters(ctx, filters);

  const counts = await Promise.all(
    POST_TABS.map(async (tab) => {
      if (resolved.postIds && resolved.postIds.length === 0) return [tab, 0] as const;
      let query = ctx.supabase
        .from("posts")
        .select("id", { count: "exact", head: true })
        .eq("workspace_id", ctx.workspace.id)
        .is("deleted_at", null);
      const statuses = POST_TAB_STATUSES[tab];
      if (statuses) query = query.in("status", [...statuses]);
      if (resolved.postIds) query = query.in("id", resolved.postIds);
      if (resolved.authorId) query = query.eq("author_id", resolved.authorId);
      if (resolved.term) query = query.or(`title.ilike."%${resolved.term}%",content.ilike."%${resolved.term}%"`);
      if (resolved.fromUtc) query = query.gte("created_at", resolved.fromUtc);
      if (resolved.toUtc) query = query.lt("created_at", resolved.toUtc);

      const { count, error } = await query;
      if (error) failRead("Posts could not be counted", error);
      return [tab, count ?? 0] as const;
    }),
  );

  return Object.fromEntries(counts) as PostCountsDto;
}

/**
 * A whole post with its variants, their accounts and its media, or null when it does not
 * exist in the caller's workspace (also for a post of another workspace or a deleted one).
 */
export async function fetchPost(
  ctx: PostsContext,
  postId: string,
  authors: ReadonlyMap<string, PostAuthorDto> = new Map(),
  options: {
    withPreviewUrls?: boolean;
    /** The caller may approve posts, so sees why any post was sent back. Authors always see their own. */
    includeRejection?: boolean;
  } = {},
): Promise<PostDto | null> {
  const { data: post, error } = await ctx.supabase
    .from("posts")
    .select(POST_COLUMNS)
    .eq("id", postId)
    .eq("workspace_id", ctx.workspace.id)
    .is("deleted_at", null)
    .maybeSingle();
  if (error) failRead("Post could not be read", error);
  if (!post) return null;

  const [variantsResult, mediaResult] = await Promise.all([
    ctx.supabase
      .from("post_variants")
      .select(
        "id, social_account_id, platform, content, platform_options, status, external_post_url, published_at, error_code, error_message, created_at",
      )
      .eq("workspace_id", ctx.workspace.id)
      .eq("post_id", post.id)
      .order("created_at", { ascending: true }),
    ctx.supabase
      .from("post_media")
      .select("id, post_variant_id, media_asset_id, position, alt_text")
      .eq("workspace_id", ctx.workspace.id)
      .eq("post_id", post.id)
      .order("position", { ascending: true }),
  ]);
  if (variantsResult.error) failRead("Post variants could not be read", variantsResult.error);
  if (mediaResult.error) failRead("Post media could not be read", mediaResult.error);

  const [accounts, assets] = await Promise.all([
    fetchPublishTargets(ctx, {
      includeDisconnected: true,
      accountIds: [...new Set(variantsResult.data.map((variant) => variant.social_account_id))],
    }),
    fetchMediaAssetsByIds(
      ctx,
      mediaResult.data.map((item) => item.media_asset_id),
      { withPreviewUrls: options.withPreviewUrls ?? true },
    ),
  ]);
  const accountsById = new Map(accounts.map((account) => [account.accountId, account]));
  const assetsById = new Map(assets.map((asset) => [asset.id, asset]));
  const accountOfVariant = new Map(variantsResult.data.map((variant) => [variant.id, variant.social_account_id]));

  const variants: PostVariantDto[] = [];
  for (const variant of variantsResult.data) {
    if (!isPlatformId(variant.platform)) continue;
    const options =
      variant.platform_options && typeof variant.platform_options === "object" && !Array.isArray(variant.platform_options)
        ? (variant.platform_options as Record<string, unknown>)
        : {};
    variants.push({
      id: variant.id,
      accountId: variant.social_account_id,
      platform: variant.platform,
      content: variant.content,
      platformOptions: options,
      status: asVariantStatus(variant.status),
      externalPostUrl: variant.external_post_url,
      publishedAt: variant.published_at,
      errorCode: variant.error_code,
      errorMessage: variant.error_message,
      account: accountsById.get(variant.social_account_id) ?? null,
    });
  }

  const media: PostMediaDto[] = [];
  for (const item of mediaResult.data) {
    // A file that was deleted from the library after it was attached is left out.
    const asset = assetsById.get(item.media_asset_id);
    if (!asset) continue;
    media.push({
      id: item.id,
      assetId: asset.id,
      position: item.position,
      altText: item.alt_text ?? asset.altText,
      variantAccountId: item.post_variant_id ? (accountOfVariant.get(item.post_variant_id) ?? null) : null,
      fileName: asset.fileName,
      mimeType: asset.mimeType,
      kind: asset.kind,
      sizeBytes: asset.sizeBytes,
      width: asset.width,
      height: asset.height,
      durationMs: asset.durationMs,
      previewUrl: asset.previewUrl,
    });
  }

  const isOwn = post.author_id === ctx.user.id;
  const rejection: PostRejectionDto | null =
    post.rejection_reason && (isOwn || options.includeRejection === true)
      ? { reason: post.rejection_reason, by: authorOf(authors, post.rejected_by), at: post.rejected_at }
      : null;

  return {
    id: post.id,
    title: post.title,
    content: post.content,
    linkUrl: post.link_url,
    campaignLabel: post.campaign_label,
    status: asPostStatus(post.status),
    source: asSource(post.source),
    author: authorOf(authors, post.author_id),
    isOwn,
    approvedBy: authorOf(authors, post.approved_by),
    approvedAt: post.approved_at,
    rejection,
    scheduledAt: post.scheduled_at,
    timezone: post.timezone,
    publishedAt: post.published_at,
    createdAt: post.created_at,
    updatedAt: post.updated_at,
    variants,
    media,
  };
}

/** A whole post for the detail page and the composer. Not-found page for non-members; null for an unknown post. */
export async function getPost(workspaceSlug: string, postId: string): Promise<PostDto | null> {
  const ctx = await requireWorkspace(workspaceSlug);
  const authors = await authorsBySlug(workspaceSlug);
  return fetchPost(ctx, postId, authors, { includeRejection: can(ctx.role, "posts.approve") });
}

/** Every member of the workspace, for the author filter of the posts list. */
export async function listPostAuthors(workspaceSlug: string): Promise<PostAuthorDto[]> {
  const authors = await authorsBySlug(workspaceSlug);
  return [...authors.values()];
}
