import type { MediaUsageDto } from "./types";

/**
 * Delete protection (docs/API_DOCUMENTATION.md 4.5): an asset cannot be deleted while a post
 * that uses it is scheduled or being published, because the publisher reads the file at
 * publish time. Pure, so the rule is unit-tested without a database.
 */

export const PROTECTING_POST_STATUSES: readonly string[] = ["scheduled", "publishing"];

export type DeleteBlocker = {
  assetId: string;
  /** The scheduled or publishing posts that use the asset. */
  posts: MediaUsageDto[];
};

export function findDeleteBlockers(
  assetIds: readonly string[],
  usage: ReadonlyMap<string, readonly MediaUsageDto[]>,
): DeleteBlocker[] {
  const blockers: DeleteBlocker[] = [];
  for (const assetId of assetIds) {
    const posts = (usage.get(assetId) ?? []).filter((post) => PROTECTING_POST_STATUSES.includes(post.status));
    if (posts.length > 0) blockers.push({ assetId, posts });
  }
  return blockers;
}

/** Message for the `CONFLICT` answer. Names the file when there is exactly one. */
export function deleteBlockedMessage(blockers: readonly DeleteBlocker[], fileNames: ReadonlyMap<string, string>): string {
  const first = blockers[0];
  if (!first) return "";
  const postCount = new Set(blockers.flatMap((blocker) => blocker.posts.map((post) => post.postId))).size;
  const posts = postCount === 1 ? "a scheduled post" : `${postCount} scheduled posts`;
  if (blockers.length === 1) {
    const name = fileNames.get(first.assetId) ?? "This file";
    return `${name} is used by ${posts} and cannot be deleted. Cancel the schedule or remove the file from the post first.`;
  }
  return `${blockers.length} of the selected files are used by ${posts} and cannot be deleted. Cancel the schedule or remove the files from the posts first.`;
}
