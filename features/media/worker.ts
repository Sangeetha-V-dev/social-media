import "server-only";

import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

import { MEDIA_BUCKET } from "./upload-rules";

/**
 * The two media steps that need the secret key. Both take a workspace id that the caller
 * read from a verified membership, never from request input.
 *
 * - `usage_counters` has no write grant for users; `increment_usage` is service-role only.
 * - Contributors may upload but the storage policy lets only publishers delete objects, so
 *   a refused upload (wrong type, over the plan limit) is removed here.
 */

/** Adds `deltaBytes` (may be negative) to the workspace's running storage total. Never throws. */
export async function adjustStorageUsage(workspaceId: string, deltaBytes: number): Promise<boolean> {
  if (!Number.isFinite(deltaBytes) || deltaBytes === 0) return true;
  try {
    const { error } = await createAdminClient().rpc("increment_usage", {
      p_workspace_id: workspaceId,
      p_metric: "storage_bytes",
      p_amount: Math.trunc(deltaBytes),
    });
    if (error) {
      logger.error("Storage usage could not be updated", { workspaceId, code: error.code, reason: error.message });
      return false;
    }
    return true;
  } catch (error) {
    logger.error("Storage usage could not be updated", { workspaceId, error });
    return false;
  }
}

/** Removes one object of the workspace's own folder. Any other path is refused. Never throws. */
export async function removeStoredObject(workspaceId: string, path: string): Promise<boolean> {
  if (!path.startsWith(`${workspaceId}/`) || path.includes("..")) {
    logger.error("Refused to remove a storage object outside the workspace folder", { workspaceId });
    return false;
  }
  try {
    const { error } = await createAdminClient().storage.from(MEDIA_BUCKET).remove([path]);
    if (error) {
      logger.warn("Storage object could not be removed", { workspaceId, reason: error.message });
      return false;
    }
    return true;
  } catch (error) {
    logger.warn("Storage object could not be removed", { workspaceId, error });
    return false;
  }
}
