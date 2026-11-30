import { randomBytes } from "node:crypto";

import { env } from "@/config/env";
import { metaDataDeletionSchema } from "@/features/accounts/schemas";
import { deleteMetaUserData } from "@/features/accounts/worker";
import { routes } from "@/lib/constants/routes";
import { logger } from "@/lib/logger";
import { declaredBodyTooLarge } from "@/lib/security/body-size";
import { parseMetaSignedRequest } from "@/lib/social/meta-shared/webhooks";

/**
 * POST /api/webhooks/meta/data-deletion
 *
 * Meta's data-deletion callback (checked 2026-11-29):
 * https://developers.facebook.com/docs/development/create-an-app/app-dashboard/data-deletion-callback
 *
 * Meta posts a form with one field, `signed_request`, signed with the app secret
 * (HMAC-SHA256, compared in constant time). The answer is the JSON Meta documents:
 * `{ "url": "<where the person can check the status>", "confirmation_code": "<code>" }`.
 *
 * What is deleted, for every account connected with that Meta login: the stored credentials
 * and the data fetched for the account (comments, conversations and messages, analytics
 * snapshots, stored webhook payloads). The accounts are marked `disconnected` and their
 * pending posts are cancelled. See `deleteMetaUserData`.
 *
 * The confirmation code is given only after the deletion succeeded. The status page
 * (`/data-deletion?code=…`) shows the code back and never looks anything up by it.
 */

const MAX_BODY_BYTES = 16 * 1024;

/** Reads `signed_request` from the raw body, as a URL-encoded or a multipart form. */
async function readSignedRequest(rawBody: string, contentType: string): Promise<string | null> {
  let value: FormDataEntryValue | string | null;
  if (contentType.toLowerCase().includes("multipart/form-data")) {
    try {
      const form = await new Response(rawBody, { headers: { "content-type": contentType } }).formData();
      value = form.get("signed_request");
    } catch {
      return null;
    }
  } else {
    value = new URLSearchParams(rawBody).get("signed_request");
  }
  const parsed = metaDataDeletionSchema.safeParse({ signed_request: value });
  return parsed.success ? parsed.data.signed_request : null;
}

export async function POST(request: Request): Promise<Response> {
  // Refused before the body is read when the sender declares more than the form can be.
  if (declaredBodyTooLarge(request.headers, MAX_BODY_BYTES)) {
    return Response.json({ error: "payload_too_large" }, { status: 413 });
  }

  // Backstop for a missing or wrong header. Bytes, not characters: the limit is in bytes
  // and a character can take up to four of them.
  const rawBody = await request.text();
  if (Buffer.byteLength(rawBody, "utf8") > MAX_BODY_BYTES) {
    return Response.json({ error: "payload_too_large" }, { status: 413 });
  }

  // Facebook Login and Instagram Login are two apps with their own secrets.
  const secrets = [env.META_APP_SECRET, env.INSTAGRAM_APP_SECRET].filter(
    (secret): secret is string => typeof secret === "string" && secret.length > 0,
  );
  if (secrets.length === 0) {
    logger.error("webhooks.meta.data_deletion.not_configured");
    return Response.json({ error: "not_configured" }, { status: 503 });
  }

  const signedRequest = await readSignedRequest(rawBody, request.headers.get("content-type") ?? "");
  let verified: { userId: string } | null = null;
  if (signedRequest !== null) {
    for (const secret of secrets) {
      verified = parseMetaSignedRequest(signedRequest, secret);
      if (verified) break;
    }
  }
  if (!verified) {
    logger.warn("webhooks.meta.data_deletion.rejected", { reason: signedRequest === null ? "malformed" : "bad_signature" });
    return Response.json({ error: "invalid_signed_request" }, { status: 401 });
  }

  const confirmationCode = randomBytes(8).toString("hex");
  try {
    const { accounts, deletedRows } = await deleteMetaUserData({ userId: verified.userId, confirmationCode });
    logger.info("webhooks.meta.data_deletion.done", { accounts, deletedRows, confirmationCode });
  } catch (error) {
    // No confirmation is given for a deletion that did not happen; Meta shows the failure.
    logger.error("webhooks.meta.data_deletion.failed", { confirmationCode, error });
    return Response.json({ error: "deletion_failed" }, { status: 500 });
  }

  const statusUrl = new URL(routes.dataDeletion(), env.NEXT_PUBLIC_APP_URL);
  statusUrl.searchParams.set("code", confirmationCode);
  return Response.json(
    { url: statusUrl.toString(), confirmation_code: confirmationCode },
    { headers: { "Cache-Control": "no-store" } },
  );
}
