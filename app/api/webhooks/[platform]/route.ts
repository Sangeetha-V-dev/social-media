import { after } from "next/server";

import { isPlatformId, type PlatformId } from "@/config/platforms";
import { processWebhookEvent, storeWebhookDelivery } from "@/features/engagement/worker";
import { logger } from "@/lib/logger";
import { declaredBodyTooLarge } from "@/lib/security/body-size";
import { verifyFacebookWebhookChallenge } from "@/lib/social/facebook";
import { verifyInstagramWebhookChallenge } from "@/lib/social/instagram";
import { buildLinkedInChallengeResponse } from "@/lib/social/linkedin";
import { getAdapter, isPlatformAvailable } from "@/lib/social/registry";
import type { SocialAdapter } from "@/lib/social/types";
import { verifyYouTubePushChallenge } from "@/lib/social/youtube";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Platform webhooks (docs/SECURITY_ARCHITECTURE.md section 11, docs/API_DOCUMENTATION.md 3.3).
 *
 * GET  — the subscription handshake of each platform.
 * POST — a delivery: raw body → signature check (constant time, in the adapter) → store in
 *        `webhook_events` → 200 at once → process in `after()`.
 *
 * Public endpoint: nothing is trusted before the signature is verified, and a delivery whose
 * signature is wrong leaves no trace in the database.
 */

/** Meta batches up to 1,000 updates per delivery; anything larger than this is not a webhook. */
const MAX_BODY_CHARS = 2_000_000;
/** The same bound for the declared size: a character is at least one byte. */
const MAX_BODY_BYTES = MAX_BODY_CHARS;

const NOT_FOUND = () => Response.json({ error: "not_found" }, { status: 404 });

type WebhookAdapter = SocialAdapter & Required<Pick<SocialAdapter, "verifyWebhook" | "parseWebhook">>;

/** The adapter of an enabled platform that has webhooks, or null (→ 404). */
function resolveWebhookAdapter(value: string): { platform: PlatformId; adapter: WebhookAdapter } | null {
  if (!isPlatformId(value) || !isPlatformAvailable(value)) return null;
  const adapter = getAdapter(value);
  if (!adapter.verifyWebhook || !adapter.parseWebhook) return null;
  return { platform: value, adapter: adapter as WebhookAdapter };
}

const text = (body: string, status = 200) =>
  new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8" } });

const FORBIDDEN = () => text("Forbidden", 403);

/** The channel id inside a YouTube hub topic URL, when it is well formed. */
function channelIdOfTopic(topic: string | null): string | null {
  if (!topic) return null;
  try {
    const channelId = new URL(topic).searchParams.get("channel_id");
    return channelId && /^[A-Za-z0-9_-]{10,40}$/.test(channelId) ? channelId : null;
  } catch {
    return null;
  }
}

/**
 * LinkedIn sends a short opaque code. The answer is an HMAC made with the same secret that
 * signs deliveries (over "hmacsha256=" + body), so a code that could look like that string
 * must never be signed: only URL-safe characters are accepted, which excludes "=".
 */
const LINKEDIN_CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

async function youtubeChallenge(params: URLSearchParams): Promise<string | null> {
  const mode = params.get("hub.mode");
  const channelId = channelIdOfTopic(params.get("hub.topic"));
  if (!channelId || (mode !== "subscribe" && mode !== "unsubscribe")) return null;
  // Confirm a subscription only for a connected channel, and an unsubscription only for one
  // that is no longer connected: nobody else can switch a connected channel's push off.
  const { data, error } = await createAdminClient()
    .from("social_accounts")
    .select("id")
    .eq("platform", "youtube")
    .eq("external_account_id", channelId)
    .neq("status", "disconnected")
    .limit(1);
  if (error || !data) return null;
  const connected = data.length > 0;
  if (connected !== (mode === "subscribe")) return null;
  return verifyYouTubePushChallenge(params, channelId);
}

export async function GET(request: Request, ctx: RouteContext<"/api/webhooks/[platform]">): Promise<Response> {
  const { platform: value } = await ctx.params;
  const resolved = resolveWebhookAdapter(value);
  if (!resolved) return NOT_FOUND();

  const params = new URL(request.url).searchParams;

  switch (resolved.platform) {
    case "facebook": {
      const challenge = verifyFacebookWebhookChallenge(params);
      return challenge === null ? FORBIDDEN() : text(challenge);
    }
    case "instagram": {
      const challenge = verifyInstagramWebhookChallenge(params);
      return challenge === null ? FORBIDDEN() : text(challenge);
    }
    case "linkedin": {
      const code = params.get("challengeCode") ?? "";
      const answer = LINKEDIN_CHALLENGE_PATTERN.test(code) ? buildLinkedInChallengeResponse(code) : null;
      return answer === null ? FORBIDDEN() : Response.json(answer);
    }
    case "youtube": {
      const challenge = await youtubeChallenge(params);
      return challenge === null ? FORBIDDEN() : text(challenge);
    }
    default:
      return NOT_FOUND();
  }
}

export async function POST(request: Request, ctx: RouteContext<"/api/webhooks/[platform]">): Promise<Response> {
  const { platform: value } = await ctx.params;
  const resolved = resolveWebhookAdapter(value);
  if (!resolved) return NOT_FOUND();
  const { platform, adapter } = resolved;

  // Refused before a byte of the body is read when the sender declares more than a delivery
  // can be. The check after reading stays as the backstop (the header can be missing or wrong).
  if (declaredBodyTooLarge(request.headers, MAX_BODY_BYTES)) {
    return Response.json({ error: "payload_too_large" }, { status: 413 });
  }

  // The raw body, exactly as sent: the signature is computed over these bytes.
  const rawBody = await request.text();
  if (rawBody.length > MAX_BODY_CHARS) {
    return Response.json({ error: "payload_too_large" }, { status: 413 });
  }

  if (!adapter.verifyWebhook(rawBody, request.headers)) {
    logger.warn("webhook.signature_rejected", { platform });
    return Response.json({ error: "invalid_signature" }, { status: 401 });
  }

  // Only now is the body parsed. The parsers skip what they do not know and never throw.
  const events = adapter.parseWebhook(rawBody);

  let stored;
  try {
    stored = await storeWebhookDelivery(platform, rawBody, events);
  } catch (error) {
    // Not stored: answer with an error so the platform delivers it again.
    logger.error("webhook.store_failed", { platform, reason: error instanceof Error ? error.name : "unknown" });
    return Response.json({ error: "temporarily_unavailable" }, { status: 503 });
  }

  // A duplicate delivery stores nothing new and is acknowledged all the same.
  if (stored.length > 0) {
    after(async () => {
      for (const row of stored) await processWebhookEvent(row);
    });
  }

  return Response.json({ received: true });
}
