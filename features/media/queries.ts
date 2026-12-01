import "server-only";

import { getLimitUsage } from "@/features/billing/limits";
import { requireWorkspace, type WorkspaceContext } from "@/lib/dal/workspace";
import { logger } from "@/lib/logger";
import type { Page } from "@/lib/validations/common";

import { MEDIA_COLUMNS, toMediaAssetDto, toMediaAssetDtos } from "./assets";
import { cursorFilter, decodeCursor, encodeCursor } from "./cursor";
import type {
  MediaAssetDto,
  MediaFacetsDto,
  MediaFilters,
  MediaUsageDto,
  StorageUsageDto,
} from "./types";

/**
 * Reads of the media library. Every query runs with the caller's session (Row Level Security
 * applies) and still filters by the workspace id of the verified membership.
 */

export const MEDIA_PAGE_SIZE = 24;
const MAX_PAGE_SIZE = 100;
const FACET_SCAN_LIMIT = 2000;

type MediaContext = Pick<WorkspaceContext, "supabase" | "workspace" | "user">;

/** Characters with a meaning in a PostgREST pattern or filter list are replaced by a space. */
function likeTerm(search: string): string {
  return search.replace(/[%_\\,()"*]/g, " ").trim();
}

/** One page of ready assets, newest first. Used by the page query and by the picker action. */
export async function fetchMediaPage(
  ctx: MediaContext,
  filters: MediaFilters = {},
  page: { cursor?: string; limit?: number } = {},
): Promise<Page<MediaAssetDto>> {
  const limit = Math.min(Math.max(page.limit ?? MEDIA_PAGE_SIZE, 1), MAX_PAGE_SIZE);

  let query = ctx.supabase
    .from("media_assets")
    .select(MEDIA_COLUMNS)
    .eq("workspace_id", ctx.workspace.id)
    .eq("status", "ready")
    .is("deleted_at", null);

  if (filters.kind) query = query.eq("kind", filters.kind);
  if (filters.folder) query = query.eq("folder", filters.folder);
  if (filters.tag) query = query.contains("tags", [filters.tag]);
  const term = filters.search ? likeTerm(filters.search) : "";
  if (term) query = query.ilike("file_name", `%${term}%`);

  const cursor = decodeCursor(page.cursor);
  if (cursor) query = query.or(cursorFilter(cursor));

  const { data, error } = await query
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit + 1);

  if (error) {
    logger.error("Media assets could not be listed", { code: error.code, reason: error.message });
    throw new Error("Media assets could not be listed");
  }

  const rows = data.slice(0, limit);
  const last = rows.at(-1);
  return {
    items: await toMediaAssetDtos(ctx, rows),
    nextCursor: data.length > limit && last ? encodeCursor({ createdAt: last.created_at, id: last.id }) : null,
  };
}

/** One page of the library. Not-found for non-members. */
export async function listMediaAssets(
  workspaceSlug: string,
  filters: MediaFilters = {},
  page: { cursor?: string; limit?: number } = {},
): Promise<Page<MediaAssetDto>> {
  const ctx = await requireWorkspace(workspaceSlug);
  return fetchMediaPage(ctx, filters, page);
}

/** One asset of the workspace, or null (also for an asset of another workspace). */
export async function getMediaAsset(workspaceSlug: string, assetId: string): Promise<MediaAssetDto | null> {
  const ctx = await requireWorkspace(workspaceSlug);
  const { data, error } = await ctx.supabase
    .from("media_assets")
    .select(MEDIA_COLUMNS)
    .eq("id", assetId)
    .eq("workspace_id", ctx.workspace.id)
    .is("deleted_at", null)
    .maybeSingle();

  if (error) {
    logger.error("Media asset could not be read", { code: error.code, reason: error.message });
    throw new Error("Media asset could not be read");
  }
  if (!data) return null;
  const [dto] = await toMediaAssetDtos(ctx, [data]);
  return dto ?? null;
}

/**
 * Ready, not deleted assets of the caller's workspace by id, in no particular order. Ids of
 * other workspaces simply do not come back. For other features (post media, validation).
 */
export async function fetchMediaAssetsByIds(
  ctx: MediaContext,
  assetIds: readonly string[],
  options: { withPreviewUrls?: boolean } = {},
): Promise<MediaAssetDto[]> {
  const ids = [...new Set(assetIds)];
  if (ids.length === 0) return [];
  const { data, error } = await ctx.supabase
    .from("media_assets")
    .select(MEDIA_COLUMNS)
    .eq("workspace_id", ctx.workspace.id)
    .eq("status", "ready")
    .is("deleted_at", null)
    .in("id", ids);
  if (error) {
    logger.error("Media assets could not be read", { code: error.code, reason: error.message });
    throw new Error("Media assets could not be read");
  }
  if (options.withPreviewUrls === false) return data.map((row) => toMediaAssetDto(row, ctx.user.id, null));
  return toMediaAssetDtos(ctx, data);
}

/** Posts that use an asset, newest first. Used by the details drawer and by delete protection. */
export async function fetchMediaUsage(ctx: MediaContext, assetIds: readonly string[]): Promise<Map<string, MediaUsageDto[]>> {
  const usage = new Map<string, MediaUsageDto[]>();
  if (assetIds.length === 0) return usage;

  const { data: links, error: linksError } = await ctx.supabase
    .from("post_media")
    .select("post_id, media_asset_id")
    .eq("workspace_id", ctx.workspace.id)
    .in("media_asset_id", [...assetIds]);
  if (linksError) {
    logger.error("Media usage could not be read", { code: linksError.code, reason: linksError.message });
    throw new Error("Media usage could not be read");
  }
  const postIds = [...new Set(links.map((link) => link.post_id))];
  if (postIds.length === 0) return usage;

  const { data: posts, error: postsError } = await ctx.supabase
    .from("posts")
    .select("id, title, content, status, scheduled_at, created_at")
    .eq("workspace_id", ctx.workspace.id)
    .is("deleted_at", null)
    .in("id", postIds)
    .order("created_at", { ascending: false });
  if (postsError) {
    logger.error("Media usage could not be read", { code: postsError.code, reason: postsError.message });
    throw new Error("Media usage could not be read");
  }

  const byId = new Map(posts.map((post) => [post.id, post]));
  for (const link of links) {
    const post = byId.get(link.post_id);
    if (!post) continue;
    const list = usage.get(link.media_asset_id) ?? [];
    if (!list.some((entry) => entry.postId === post.id)) {
      list.push({
        postId: post.id,
        title: post.title,
        excerpt: post.content.slice(0, 80),
        status: post.status,
        scheduledAt: post.scheduled_at,
      });
    }
    usage.set(link.media_asset_id, list);
  }
  return usage;
}

/** "Used in" list of one asset. */
export async function getMediaUsage(workspaceSlug: string, assetId: string): Promise<MediaUsageDto[]> {
  const ctx = await requireWorkspace(workspaceSlug);
  const usage = await fetchMediaUsage(ctx, [assetId]);
  return usage.get(assetId) ?? [];
}

/** Folders and tags in use, sorted, for the filter controls. */
export async function getMediaFacets(workspaceSlug: string): Promise<MediaFacetsDto> {
  const ctx = await requireWorkspace(workspaceSlug);
  const { data, error } = await ctx.supabase
    .from("media_assets")
    .select("folder, tags")
    .eq("workspace_id", ctx.workspace.id)
    .eq("status", "ready")
    .is("deleted_at", null)
    .order("created_at", { ascending: false })
    .limit(FACET_SCAN_LIMIT);

  if (error) {
    logger.error("Media folders could not be read", { code: error.code, reason: error.message });
    throw new Error("Media folders could not be read");
  }

  const folders = new Set<string>(["/"]);
  const tags = new Set<string>();
  for (const row of data) {
    folders.add(row.folder);
    for (const tag of row.tags) tags.add(tag);
  }
  return { folders: [...folders].sort(), tags: [...tags].sort() };
}

/** Storage used against the plan limit, or null when it could not be read. */
export async function getStorageUsage(workspaceSlug: string): Promise<StorageUsageDto | null> {
  const ctx = await requireWorkspace(workspaceSlug);
  const usage = await getLimitUsage(ctx, "storage_bytes");
  if (!usage) return null;
  return { usedBytes: usage.used, limitBytes: usage.limit, planName: usage.planName };
}
