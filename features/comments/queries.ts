import "server-only";

import { PAGINATION } from "@/config/limits";
import { isPlatformId, type PlatformId } from "@/config/platforms";
import { resolveEngagementCapabilities } from "@/features/engagement/capabilities";
import { decodeCursor, encodeCursor, keysetAfter } from "@/features/engagement/cursor";
import { toSafeHref, toSafeImageSrc } from "@/features/engagement/linkify";
import { requireWorkspacePermission, type WorkspaceContext } from "@/lib/dal/workspace";
import { logger } from "@/lib/logger";
import { uuidSchema } from "@/lib/validations/common";

import { commentFiltersSchema } from "./schemas";
import {
  COMMENT_SENTIMENTS,
  COMMENT_STATUSES,
  SENTIMENT_UNLABELLED,
  type CommentAccountDto,
  type CommentCapabilitiesDto,
  type CommentDto,
  type CommentFilters,
  type CommentListDto,
  type CommentPostDto,
  type CommentPostGroupDto,
  type CommentSentiment,
  type CommentStatus,
  type CommentThreadDto,
} from "./types";

/*
 * Reads use the user-session client, so Row Level Security applies; every query also filters
 * by the workspace id of the verified membership.
 */

const COMMENT_COLUMNS =
  "id, social_account_id, platform, external_post_id, post_variant_id, parent_comment_id, direction, author_name, author_avatar_url, body, status, is_hidden, sentiment, assigned_to, platform_created_at";

const EXCERPT_LENGTH = 140;
const MAX_THREAD_REPLIES = 100;

type CommentRow = {
  id: string;
  social_account_id: string;
  platform: string;
  external_post_id: string;
  post_variant_id: string | null;
  parent_comment_id: string | null;
  direction: string;
  author_name: string | null;
  author_avatar_url: string | null;
  body: string;
  status: string;
  is_hidden: boolean;
  sentiment: string | null;
  assigned_to: string | null;
  platform_created_at: string;
};

type AccountInfo = { dto: CommentAccountDto; capabilities: CommentCapabilitiesDto };

function toStatus(value: string): CommentStatus {
  return (COMMENT_STATUSES as readonly string[]).includes(value) ? (value as CommentStatus) : "read";
}

function toSentiment(value: string | null): CommentSentiment | null {
  return value !== null && (COMMENT_SENTIMENTS as readonly string[]).includes(value)
    ? (value as CommentSentiment)
    : null;
}

function toCommentDto(row: CommentRow, platform: PlatformId): CommentDto {
  return {
    id: row.id,
    socialAccountId: row.social_account_id,
    platform,
    externalPostId: row.external_post_id,
    parentCommentId: row.parent_comment_id,
    direction: row.direction === "outbound" ? "outbound" : "inbound",
    authorName: row.author_name,
    authorAvatarUrl: toSafeImageSrc(row.author_avatar_url),
    body: row.body,
    status: toStatus(row.status),
    isHidden: row.is_hidden,
    sentiment: toSentiment(row.sentiment),
    assignedTo: row.assigned_to,
    platformCreatedAt: row.platform_created_at,
  };
}

async function loadAccounts(ctx: WorkspaceContext, ids: readonly string[]): Promise<Map<string, AccountInfo>> {
  const accounts = new Map<string, AccountInfo>();
  if (ids.length === 0) return accounts;

  const { data, error } = await ctx.supabase
    .from("social_accounts")
    .select("id, platform, display_name, username, avatar_url, capabilities")
    .eq("workspace_id", ctx.workspace.id)
    .in("id", [...new Set(ids)]);
  if (error) {
    logger.error("Comment accounts query failed", { code: error.code, message: error.message });
    throw new Error("Comment accounts query failed");
  }

  for (const row of data) {
    if (!isPlatformId(row.platform)) continue;
    const capabilities = resolveEngagementCapabilities(row.platform, row.capabilities);
    accounts.set(row.id, {
      dto: {
        id: row.id,
        platform: row.platform,
        displayName: row.display_name,
        username: row.username,
        avatarUrl: toSafeImageSrc(row.avatar_url),
      },
      capabilities: {
        reply: capabilities.comments.reply,
        hide: capabilities.comments.hide,
        delete: capabilities.comments.delete,
      },
    });
  }
  return accounts;
}

type PostInfo = { excerpt: string | null; url: string | null };

async function loadPosts(ctx: WorkspaceContext, variantIds: readonly string[]): Promise<Map<string, PostInfo>> {
  const posts = new Map<string, PostInfo>();
  if (variantIds.length === 0) return posts;

  const { data, error } = await ctx.supabase
    .from("post_variants")
    .select("id, content, external_post_url")
    .eq("workspace_id", ctx.workspace.id)
    .in("id", [...new Set(variantIds)]);
  if (error) {
    // The comments are still useful without the post text.
    logger.warn("Comment posts query failed", { code: error.code, message: error.message });
    return posts;
  }

  for (const row of data) {
    const text = row.content?.replace(/\s+/g, " ").trim() ?? "";
    const points = Array.from(text);
    posts.set(row.id, {
      excerpt:
        text === ""
          ? null
          : points.length <= EXCERPT_LENGTH
            ? text
            : `${points.slice(0, EXCERPT_LENGTH - 1).join("")}…`,
      url: row.external_post_url ? toSafeHref(row.external_post_url) : null,
    });
  }
  return posts;
}

function toPostDto(row: CommentRow, posts: Map<string, PostInfo>): CommentPostDto {
  const info = row.post_variant_id ? posts.get(row.post_variant_id) : undefined;
  return {
    externalPostId: row.external_post_id,
    postVariantId: row.post_variant_id,
    excerpt: info?.excerpt ?? null,
    url: info?.url ?? null,
  };
}

/**
 * Comments written by other people, newest first, grouped by the post they belong to.
 * Groups keep the order of their newest comment. Deleted comments are never listed.
 *
 * @param filters Untrusted (search params): anything invalid is ignored.
 * @param cursor  `nextCursor` of the previous page.
 */
export async function listComments(
  workspaceSlug: string,
  filters: CommentFilters = {},
  cursor?: string | null,
): Promise<CommentListDto> {
  const ctx = await requireWorkspacePermission(workspaceSlug, "engagement.read");
  const parsed = commentFiltersSchema.safeParse(filters);
  const { accountId, sentiment, status = "active" } = parsed.success ? parsed.data : {};
  const limit = PAGINATION.defaultLimit;

  let query = ctx.supabase
    .from("comments")
    .select(COMMENT_COLUMNS)
    .eq("workspace_id", ctx.workspace.id)
    .eq("direction", "inbound");

  query = status === "active" ? query.in("status", ["new", "read", "replied"]) : query.eq("status", status);
  if (accountId) query = query.eq("social_account_id", accountId);
  if (sentiment === SENTIMENT_UNLABELLED) query = query.is("sentiment", null);
  else if (sentiment) query = query.eq("sentiment", sentiment);

  const after = decodeCursor(cursor);
  // The plain bound lets the index skip everything before the cursor; the `or` breaks ties.
  if (after) query = query.lte("platform_created_at", after.at).or(keysetAfter("platform_created_at", after));

  const { data, error } = await query
    .order("platform_created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit + 1);
  if (error) {
    logger.error("Comment list failed", { code: error.code, message: error.message });
    throw new Error("Comment list failed");
  }

  const rows = data.slice(0, limit);
  const last = rows.at(-1);
  const nextCursor = data.length > limit && last ? encodeCursor(last.platform_created_at, last.id) : null;

  const [accounts, posts] = await Promise.all([
    loadAccounts(
      ctx,
      rows.map((row) => row.social_account_id),
    ),
    loadPosts(
      ctx,
      rows.flatMap((row) => (row.post_variant_id ? [row.post_variant_id] : [])),
    ),
  ]);

  const groups = new Map<string, CommentPostGroupDto>();
  let count = 0;
  for (const row of rows) {
    const account = accounts.get(row.social_account_id);
    if (!account) continue;
    const key = `${row.social_account_id}:${row.external_post_id}`;
    let group = groups.get(key);
    if (!group) {
      group = { key, account: account.dto, post: toPostDto(row, posts), comments: [] };
      groups.set(key, group);
    }
    group.comments.push(toCommentDto(row, account.dto.platform));
    count += 1;
  }

  return { groups: [...groups.values()], count, nextCursor };
}

/**
 * One comment with its thread: the top-level comment and its replies, oldest first, plus
 * what the connected account can do with it. Null when the comment does not exist in this
 * workspace (or the id is not a UUID).
 */
export async function getCommentThread(workspaceSlug: string, commentId: string): Promise<CommentThreadDto | null> {
  const ctx = await requireWorkspacePermission(workspaceSlug, "engagement.read");
  const id = uuidSchema.safeParse(commentId);
  if (!id.success) return null;

  const { data: selected, error } = await ctx.supabase
    .from("comments")
    .select(COMMENT_COLUMNS)
    .eq("workspace_id", ctx.workspace.id)
    .eq("id", id.data)
    .maybeSingle();
  if (error) {
    logger.error("Comment thread failed", { code: error.code, message: error.message });
    throw new Error("Comment thread failed");
  }
  if (!selected) return null;

  let root: CommentRow = selected;
  if (selected.parent_comment_id) {
    const { data: parent, error: parentError } = await ctx.supabase
      .from("comments")
      .select(COMMENT_COLUMNS)
      .eq("workspace_id", ctx.workspace.id)
      .eq("id", selected.parent_comment_id)
      .maybeSingle();
    if (parentError) {
      logger.error("Comment thread failed", { code: parentError.code, message: parentError.message });
      throw new Error("Comment thread failed");
    }
    if (parent) root = parent;
  }

  const [replies, accounts, posts] = await Promise.all([
    ctx.supabase
      .from("comments")
      .select(COMMENT_COLUMNS)
      .eq("workspace_id", ctx.workspace.id)
      .eq("parent_comment_id", root.id)
      .neq("status", "deleted")
      // The newest replies when there are more than fit; put back in reading order below.
      .order("platform_created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(MAX_THREAD_REPLIES),
    loadAccounts(ctx, [root.social_account_id]),
    loadPosts(ctx, root.post_variant_id ? [root.post_variant_id] : []),
  ]);
  if (replies.error) {
    logger.error("Comment thread failed", { code: replies.error.code, message: replies.error.message });
    throw new Error("Comment thread failed");
  }

  const account = accounts.get(root.social_account_id);
  if (!account) return null;
  const platform = account.dto.platform;

  return {
    selectedId: selected.id,
    root: toCommentDto(root, platform),
    replies: [...replies.data].reverse().map((row) => toCommentDto(row, platform)),
    account: account.dto,
    post: toPostDto(root, posts),
    capabilities: account.capabilities,
  };
}

/** Connected accounts of the workspace, for the account filter. */
export async function listCommentAccounts(workspaceSlug: string): Promise<CommentAccountDto[]> {
  const ctx = await requireWorkspacePermission(workspaceSlug, "engagement.read");

  const { data, error } = await ctx.supabase
    .from("social_accounts")
    .select("id, platform, display_name, username, avatar_url")
    .eq("workspace_id", ctx.workspace.id)
    .neq("status", "disconnected")
    .order("display_name", { ascending: true })
    .limit(200);
  if (error) {
    logger.error("Comment account list failed", { code: error.code, message: error.message });
    throw new Error("Comment account list failed");
  }

  return data.flatMap((row) =>
    isPlatformId(row.platform)
      ? [
          {
            id: row.id,
            platform: row.platform,
            displayName: row.display_name,
            username: row.username,
            avatarUrl: toSafeImageSrc(row.avatar_url),
          },
        ]
      : [],
  );
}

/** How many comments from other people are still `new`. */
export async function countNewComments(workspaceSlug: string): Promise<number> {
  const ctx = await requireWorkspacePermission(workspaceSlug, "engagement.read");

  const { count, error } = await ctx.supabase
    .from("comments")
    .select("id", { count: "exact", head: true })
    .eq("workspace_id", ctx.workspace.id)
    .eq("direction", "inbound")
    .eq("status", "new");
  if (error) {
    logger.error("Comment count failed", { code: error.code, message: error.message });
    throw new Error("Comment count failed");
  }
  return count ?? 0;
}
