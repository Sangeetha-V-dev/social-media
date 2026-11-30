import { can, canDeletePost, canEditPost, type Role } from "@/lib/dal/permissions";

import { EDITABLE_POST_STATUSES, type PostPermissionsDto, type PostStatus } from "./types";

/**
 * What a role may do with one post, from the permission matrix and the post's status. Pure and
 * client-safe. The UI uses it to hide controls; every Server Action applies the same rules
 * with the row it read itself.
 *
 * Contributors (roles without `posts.edit_any`) work only on their own posts, and only while
 * the post is a draft or waiting for approval — the same rule as the database policies.
 */

const AUTHOR_EDITABLE: readonly PostStatus[] = ["draft", "pending_approval"];

export type PostFacts = { status: PostStatus; isOwn: boolean };

export function canEditPostNow(role: Role, post: PostFacts): boolean {
  if (!EDITABLE_POST_STATUSES.includes(post.status)) return false;
  if (can(role, "posts.edit_any")) return true;
  return canEditPost(role, { isOwn: post.isOwn }) && AUTHOR_EDITABLE.includes(post.status);
}

export function canDeletePostNow(role: Role, post: PostFacts): boolean {
  if (post.status === "publishing") return false;
  if (can(role, "posts.delete_any")) return true;
  return canDeletePost(role, { isOwn: post.isOwn }) && post.status === "draft";
}

export function canSubmitPostNow(role: Role, post: PostFacts): boolean {
  if (post.status !== "draft" || !can(role, "posts.submit_for_approval")) return false;
  return can(role, "posts.edit_any") || post.isOwn;
}

export function canApprovePostNow(role: Role, post: Pick<PostFacts, "status">): boolean {
  return post.status === "pending_approval" && can(role, "posts.approve");
}

export function getPostPermissions(role: Role, post: PostFacts): PostPermissionsDto {
  return {
    canEdit: canEditPostNow(role, post),
    canDelete: canDeletePostNow(role, post),
    canDuplicate: can(role, "posts.create"),
    canSubmit: canSubmitPostNow(role, post),
    canApprove: canApprovePostNow(role, post),
    canSchedule: can(role, "posts.schedule"),
  };
}
