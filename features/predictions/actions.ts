"use server";

import { z } from "zod";

import { isPlatformId } from "@/config/platforms";
import { logActivity } from "@/lib/audit/log";
import { can } from "@/lib/dal/permissions";
import { getSession } from "@/lib/dal/session";
import { authorizeAction } from "@/lib/dal/workspace";
import { logger } from "@/lib/logger";
import { extractFeatures, MIN_TRAINING_POSTS, type PostFeatures } from "@/lib/prediction";
import { rateLimit } from "@/lib/security/rate-limit";
import { fail, ok, type ActionResult } from "@/lib/utils/result";
import { zonedDateTimeToUtc } from "@/lib/utils/timezone";
import { workspaceSlugSchema } from "@/lib/validations/common";

import { predictWithModel } from "./model";
import { loadAccountModel } from "./queries";
import { predictDraftSchema } from "./schemas";
import type { DraftPredictionDto } from "./types";
import { storePredictionResult } from "./worker";

/**
 * Estimates how a draft may perform on one account, from that account's ACTIVE model only.
 *
 * Order: session → input → membership and `predictions.read` → rate limit → work → audit.
 * Without an active model the answer is `{ status: "insufficient_data" }` with the two post
 * counts and no other number: nothing is estimated from another account or made up.
 * A successful estimate is stored in `prediction_results` so its real result can be
 * compared later, but only for a role that can write posts (`posts.create`). A viewer gets
 * the same estimate and no row: a role that can only read does not add data to the workspace.
 */
export async function predictDraftAction(
  workspaceSlug: string,
  draftInput: unknown,
): Promise<ActionResult<DraftPredictionDto>> {
  const session = await getSession();
  if (!session) return fail("UNAUTHENTICATED", "Sign in to continue.");

  const slug = workspaceSlugSchema.safeParse(workspaceSlug);
  const parsed = predictDraftSchema.safeParse(draftInput);
  if (!slug.success || !parsed.success) {
    return fail("VALIDATION", "Check the draft and try again.", {
      fieldErrors: parsed.success ? { workspaceSlug: ["Invalid workspace"] } : z.flattenError(parsed.error).fieldErrors,
    });
  }
  const input = parsed.data;

  const auth = await authorizeAction<DraftPredictionDto>(slug.data, "predictions.read");
  if (!auth.ok) return auth;
  const ctx = auth.ctx;
  const { workspace, user, supabase } = ctx;

  // Its own counter: estimates are cheap reads of the model and do not use up the allowance
  // of the AI writing features.
  const limit = await rateLimit("predictDraft", user.id);
  if (!limit.allowed) {
    return fail("RATE_LIMITED", "Too many estimates in a short time. Try again in a moment.", {
      retryAfterSeconds: limit.retryAfterSeconds,
    });
  }

  const account = await supabase
    .from("social_accounts")
    .select("id, platform")
    .eq("id", input.socialAccountId)
    .eq("workspace_id", workspace.id)
    .maybeSingle();
  if (account.error) {
    logger.error("Predict draft: account lookup failed", { code: account.error.code, message: account.error.message });
    return fail("INTERNAL", "The estimate could not be made. Try again.");
  }
  if (!account.data || !isPlatformId(account.data.platform)) {
    return fail("NOT_FOUND", "This account was not found in the workspace.");
  }

  // A saved variant is linked only when it belongs to this workspace and this account.
  let postId: string | null = null;
  let postVariantId: string | null = null;
  if (input.postVariantId) {
    const variant = await supabase
      .from("post_variants")
      .select("id, post_id")
      .eq("id", input.postVariantId)
      .eq("workspace_id", workspace.id)
      .eq("social_account_id", account.data.id)
      .maybeSingle();
    if (variant.error) {
      logger.error("Predict draft: variant lookup failed", { code: variant.error.code, message: variant.error.message });
      return fail("INTERNAL", "The estimate could not be made. Try again.");
    }
    if (!variant.data) return fail("NOT_FOUND", "This post was not found for the account.");
    postId = variant.data.post_id;
    postVariantId = variant.data.id;
  }

  let model: Awaited<ReturnType<typeof loadAccountModel>>;
  try {
    model = await loadAccountModel(ctx, account.data.id);
  } catch {
    return fail("INTERNAL", "The estimate could not be made. Try again.");
  }
  if (!model.model) {
    return ok({
      status: "insufficient_data",
      required: MIN_TRAINING_POSTS,
      available: model.quality.status === "insufficient_data" ? model.quality.available : null,
    });
  }

  let features: PostFeatures;
  try {
    const publishedAt = input.publishAt
      ? new Date(input.publishAt)
      : input.localDateTime
        ? zonedDateTimeToUtc(input.localDateTime.slice(0, 10), input.localDateTime.slice(11), workspace.timezone).instant
        : new Date();
    features = extractFeatures(
      {
        publishedAt,
        platform: account.data.platform,
        text: input.text,
        mediaType: input.mediaType,
        ...(input.hasLink ? { hasLink: true } : {}),
      },
      workspace.timezone,
    );
  } catch {
    return fail("VALIDATION", "Check the planned time and try again.", {
      fieldErrors: { localDateTime: ["This date and time cannot be used in the workspace time zone"] },
    });
  }

  const { result, dto } = predictWithModel(model.model, features);
  const mayStore = can(ctx.role, "posts.create");
  const id = mayStore
    ? await storePredictionResult({
        workspaceId: workspace.id,
        socialAccountId: account.data.id,
        modelId: model.model.row.id,
        postId,
        postVariantId,
        prediction: result,
      })
    : null;

  if (mayStore) {
    await logActivity(
      ctx,
      "prediction.created",
      { type: "prediction_result", id },
      { social_account_id: account.data.id, model_id: model.model.row.id, stored: id !== null },
    );
  }

  return ok({ status: "ready", prediction: { ...dto, id } });
}
