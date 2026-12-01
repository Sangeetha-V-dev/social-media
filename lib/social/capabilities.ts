import "server-only";

import type { PlatformId } from "@/config/platforms";

import type { PlatformCapabilities } from "./types";

/**
 * Capability matrix as data (docs/SOCIAL_API_INTEGRATIONS.md section 2).
 *
 * `PLATFORM_CAPABILITIES` is what the official API offers AND this app has built.
 * `deriveCapabilities()` narrows it to what one connected account can really do, from the
 * scopes that were actually granted. The result is stored in `social_accounts.capabilities`.
 *
 * A capability is `false` when the official API does not offer it, or offers it only through
 * something not built yet. It is never switched on by assumption.
 */

const NONE: PlatformCapabilities = {
  publish: { text: false, image: false, video: false, carousel: false, story: false, poll: false, link: false },
  comments: { read: false, reply: false, hide: false, delete: false },
  messaging: { read: false, send: false, replyWindowHours: null },
  analytics: { account: false, post: false },
  webhooks: false,
  limits: { maxTextLength: 0, maxMedia: 0 },
};

export const PLATFORM_CAPABILITIES: Readonly<Partial<Record<PlatformId, PlatformCapabilities>>> = {
  facebook: {
    // Pages only. `carousel` = one post with several photos. Polls, Groups and personal
    // timelines are not in the API. Page stories are not built.
    publish: { text: true, image: true, video: true, carousel: true, story: false, poll: false, link: true },
    comments: { read: true, reply: true, hide: true, delete: true },
    messaging: { read: true, send: true, replyWindowHours: 24 },
    // Impressions are no longer provided by Page Insights; views and reach are.
    analytics: { account: true, post: true },
    webhooks: true,
    limits: { maxTextLength: 63_206, maxMedia: 10 },
  },
  instagram: {
    // Professional accounts only. No text-only posts and no clickable links in the API.
    publish: { text: false, image: true, video: true, carousel: true, story: true, poll: false, link: false },
    comments: { read: true, reply: true, hide: true, delete: true },
    messaging: { read: true, send: true, replyWindowHours: 24 },
    analytics: { account: true, post: true },
    webhooks: true,
    limits: { maxTextLength: 2_200, maxMedia: 20, maxHashtags: 30 },
  },
  linkedin: {
    // `carousel` = multi-image post (2–20 images). Video and polls exist in the API but are
    // not built. Comments, statistics and webhooks need Community Management API scopes, so
    // they derive to `false` for a member profile connected with the self-serve scopes.
    publish: { text: true, image: true, video: false, carousel: true, story: false, poll: false, link: true },
    // LinkedIn has no hide-comment endpoint.
    comments: { read: true, reply: true, hide: false, delete: true },
    // The Messages API is restricted to approved partners and forbids automated sends.
    messaging: { read: false, send: false, replyWindowHours: null },
    analytics: { account: true, post: true },
    webhooks: true,
    limits: { maxTextLength: 3_000, maxMedia: 20 },
  },
  youtube: {
    // Video upload only. Community posts are a pilot for selected partners. There is no
    // API flag for Shorts, so "publish as Short" is not offered.
    publish: { text: false, image: false, video: true, carousel: false, story: false, poll: false, link: false },
    // `hide` = hold for review; `delete` = reject (the documented path for a channel owner).
    comments: { read: true, reply: true, hide: true, delete: true },
    messaging: { read: false, send: false, replyWindowHours: null },
    analytics: { account: true, post: true },
    // Push notifications cover uploads and title/description changes only; comments are polled.
    webhooks: true,
    limits: { maxTextLength: 5_000, maxMedia: 1 },
  },
};

/** Static capabilities of a platform. All `false` for a platform without an adapter. */
export function getPlatformCapabilities(platform: PlatformId): PlatformCapabilities {
  return structuredClone(PLATFORM_CAPABILITIES[platform] ?? NONE);
}

/**
 * Scopes needed per capability: a list of alternatives, each a set that must be granted in
 * full. An empty list means "no scope needed beyond being connected".
 */
type ScopeRule = readonly (readonly string[])[];

type ScopeRules = {
  publish: ScopeRule;
  commentsRead: ScopeRule;
  commentsWrite: ScopeRule;
  messaging: ScopeRule;
  analyticsAccount: ScopeRule;
  analyticsPost: ScopeRule;
  webhooks: ScopeRule;
};

const YT = "https://www.googleapis.com/auth/";

export const CAPABILITY_SCOPES: Readonly<Partial<Record<PlatformId, ScopeRules>>> = {
  facebook: {
    publish: [["pages_manage_posts"]],
    commentsRead: [["pages_read_engagement", "pages_read_user_content"]],
    commentsWrite: [["pages_manage_engagement"]],
    messaging: [["pages_messaging"]],
    analyticsAccount: [["read_insights", "pages_read_engagement"]],
    analyticsPost: [["read_insights", "pages_read_engagement"]],
    webhooks: [["pages_manage_metadata"]],
  },
  instagram: {
    publish: [["instagram_business_basic", "instagram_business_content_publish"]],
    commentsRead: [["instagram_business_basic", "instagram_business_manage_comments"]],
    commentsWrite: [["instagram_business_basic", "instagram_business_manage_comments"]],
    messaging: [["instagram_business_basic", "instagram_business_manage_messages"]],
    analyticsAccount: [["instagram_business_basic", "instagram_business_manage_insights"]],
    analyticsPost: [["instagram_business_basic", "instagram_business_manage_insights"]],
    // Webhooks deliver comments and messages: at least one of the two scopes.
    webhooks: [["instagram_business_manage_comments"], ["instagram_business_manage_messages"]],
  },
  linkedin: {
    publish: [["w_member_social"], ["w_organization_social"]],
    commentsRead: [["r_organization_social_feed"], ["r_organization_social"]],
    commentsWrite: [["w_organization_social_feed"]],
    messaging: [],
    analyticsAccount: [["rw_organization_admin"]],
    analyticsPost: [["rw_organization_admin"], ["r_member_postAnalytics"]],
    webhooks: [["rw_organization_admin"]],
  },
  youtube: {
    publish: [[`${YT}youtube.upload`], [`${YT}youtube.force-ssl`], [`${YT}youtube`]],
    commentsRead: [[`${YT}youtube.force-ssl`]],
    commentsWrite: [[`${YT}youtube.force-ssl`]],
    messaging: [],
    analyticsAccount: [[`${YT}yt-analytics.readonly`]],
    analyticsPost: [[`${YT}youtube.readonly`], [`${YT}youtube.force-ssl`], [`${YT}youtube`]],
    webhooks: [[`${YT}youtube.readonly`], [`${YT}youtube.force-ssl`], [`${YT}youtube`]],
  },
};

function satisfied(rule: ScopeRule, granted: ReadonlySet<string>): boolean {
  if (rule.length === 0) return true;
  return rule.some((alternative) => alternative.every((scope) => granted.has(scope)));
}

/**
 * What one connected account can do: the platform's capabilities, minus everything whose
 * scopes were not granted (Google and Meta let the person untick individual permissions).
 */
export function deriveCapabilities(platform: PlatformId, grantedScopes: readonly string[]): PlatformCapabilities {
  const base = getPlatformCapabilities(platform);
  const rules = CAPABILITY_SCOPES[platform];
  if (!rules) return base;
  const granted = new Set(grantedScopes);

  const canPublish = satisfied(rules.publish, granted);
  const canReadComments = satisfied(rules.commentsRead, granted);
  const canWriteComments = satisfied(rules.commentsWrite, granted);
  const canMessage = satisfied(rules.messaging, granted);

  return {
    publish: {
      text: base.publish.text && canPublish,
      image: base.publish.image && canPublish,
      video: base.publish.video && canPublish,
      carousel: base.publish.carousel && canPublish,
      story: base.publish.story && canPublish,
      poll: base.publish.poll && canPublish,
      link: base.publish.link && canPublish,
    },
    comments: {
      read: base.comments.read && canReadComments,
      reply: base.comments.reply && canWriteComments,
      hide: base.comments.hide && canWriteComments,
      delete: base.comments.delete && canWriteComments,
    },
    messaging: {
      read: base.messaging.read && canMessage,
      send: base.messaging.send && canMessage,
      replyWindowHours: base.messaging.replyWindowHours,
    },
    analytics: {
      account: base.analytics.account && satisfied(rules.analyticsAccount, granted),
      post: base.analytics.post && satisfied(rules.analyticsPost, granted),
    },
    webhooks: base.webhooks && satisfied(rules.webhooks, granted),
    limits: base.limits,
  };
}
