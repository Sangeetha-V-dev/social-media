import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

import { env } from "@/config/env";

import { parseDate } from "../parse";
import type { NormalisedEvent } from "../types";

import { youtubePushTopic } from "./constants";

/**
 * YouTube push notifications (PubSubHubbub) for uploads and title/description changes.
 * https://developers.google.com/youtube/v3/guides/push_notifications (checked 2026-11-29)
 *
 * The YouTube page names the hub and the topic URL but does NOT describe the challenge echo,
 * `hub.secret` or the `X-Hub-Signature` header. Those follow the PubSubHubbub 0.4
 * specification the page refers to (UNVERIFIED against a Google page): the hub signs each
 * notification with HMAC-SHA1 of the body, keyed with the `hub.secret` given at subscription.
 * Treat a notification as a hint only and re-read the video through the Data API.
 * Comments are never pushed; they are polled.
 */

/**
 * The `hub.secret` to send when subscribing: `YOUTUBE_PUSH_SECRET` when set, otherwise a
 * value derived from the Google client secret (a one-way HMAC; the client secret is not
 * exposed). Returns null when neither is configured.
 */
export function getYouTubePushSecret(): string | null {
  if (env.YOUTUBE_PUSH_SECRET) return env.YOUTUBE_PUSH_SECRET;
  const clientSecret = env.GOOGLE_CLIENT_SECRET;
  if (!clientSecret) return null;
  return createHmac("sha256", clientSecret).update("youtube-push-hub-secret-v1", "utf8").digest("hex");
}

export function verifyYouTubeWebhook(rawBody: string, headers: Headers): boolean {
  const secret = getYouTubePushSecret();
  const header = headers.get("x-hub-signature")?.trim() ?? "";
  const [scheme, received] = header.split("=");
  if (!secret || scheme !== "sha1" || !received || !/^[0-9a-f]{40}$/i.test(received)) return false;
  const expected = createHmac("sha1", secret).update(rawBody, "utf8").digest();
  return timingSafeEqual(expected, Buffer.from(received.toLowerCase(), "hex"));
}

/**
 * Subscription check: the hub sends `GET ?hub.mode&hub.topic&hub.challenge`. Returns the
 * challenge to echo when the topic is the feed of `channelId`, otherwise null.
 */
export function verifyYouTubePushChallenge(params: URLSearchParams, channelId: string): string | null {
  const mode = params.get("hub.mode");
  const challenge = params.get("hub.challenge");
  if ((mode !== "subscribe" && mode !== "unsubscribe") || !challenge) return null;
  return params.get("hub.topic") === youtubePushTopic(channelId) ? challenge : null;
}

function tag(xml: string, name: string): string | null {
  const match = new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml);
  return match?.[1]?.trim() || null;
}

/**
 * Reads the Atom feed without an XML library: only four simple text elements per `<entry>`
 * are needed, and each value is checked against a strict pattern before it is used.
 */
export function parseYouTubeWebhook(rawBody: string): NormalisedEvent[] {
  const events: NormalisedEvent[] = [];
  for (const match of rawBody.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const entry = match[1] ?? "";
    const videoId = tag(entry, "yt:videoId");
    const channelId = tag(entry, "yt:channelId");
    if (!videoId || !channelId || !/^[A-Za-z0-9_-]{6,20}$/.test(videoId) || !/^[A-Za-z0-9_-]{10,40}$/.test(channelId)) {
      continue;
    }
    const published = parseDate(tag(entry, "published"));
    const updated = parseDate(tag(entry, "updated"));
    // A first notification arrives within moments of publishing; later ones are edits.
    const isNew = published !== null && updated !== null && updated.getTime() - published.getTime() < 60_000;
    events.push({
      type: "post",
      action: isNew ? "published" : "updated",
      externalAccountId: channelId,
      dedupeKey: `youtube:video:${videoId}:${updated?.toISOString() ?? "unknown"}`,
      externalPostId: videoId,
      occurredAt: updated ?? published,
    });
  }
  return events;
}
