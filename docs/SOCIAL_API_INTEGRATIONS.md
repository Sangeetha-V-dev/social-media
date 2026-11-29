# SocialFlow AI — Social API Integrations

> Part of the SocialFlow AI blueprint. Read `PROJECT_CREATION_BLUEPRINT.md` first.
> All facts were read from official developer documentation on **2026-11-28**. Platform rules change often: re-check the linked page before building each adapter.
> Items marked **UNVERIFIED** could not be confirmed on an official page and must be checked before they are relied on.

## 1. Ground rules

1. Only official, documented APIs. No scraping, no browser automation, no unofficial or private endpoints, no shared "grey" tokens.
2. If the official API cannot do something, the product does not offer it for that platform. The UI shows "Not supported by <platform>".
3. Every platform has its own adapter folder. Platform logic is never mixed in one file.
4. The app schedules posts itself (section 5). Native platform scheduling is not used in version 1, so behaviour is the same everywhere.
5. Automated public replies and automated direct messages always go through human approval by default (see `PROJECT_ARCHITECTURE.md`, AI section).
6. Capabilities are data, not assumptions: each adapter declares what it supports, and the UI reads that declaration.

## 2. Capability comparison

Legend: ✅ supported by the official API · ⚠️ supported with important conditions · ❌ not available in the official API · "App-side" means SocialFlow's own scheduler publishes at the chosen time.

| Platform | OAuth | Publishing | Scheduling | Comments | Messaging | Analytics |
|----------|-------|------------|------------|----------|-----------|-----------|
| Instagram | ✅ OAuth 2.0 (Instagram Login or Facebook Login). 60-day token, refreshable. | ⚠️ Professional accounts only. Image, video, Reels, Stories, carousel. Media must be at a public URL. About 50 posts / 24h. | App-side (no native parameter) | ✅ Read, reply, hide, delete. Webhooks. | ⚠️ User must message first. 24h reply window. Needs App Review. | ✅ Account and media insights (`views`, `reach`, …). `impressions` is deprecated. |
| Facebook | ✅ Facebook Login. Long-lived Page token. No refresh token. | ⚠️ Pages only. Text, link, photo, video, Reels. No Groups, no personal timelines. | App-side (native exists: 10 min–30 days, not used in v1) | ✅ Read, reply, hide, delete. Webhooks. | ⚠️ Messenger. 24h window. Needs App Review. | ✅ Page and post insights. Several metrics were renamed in 2025–2026. |
| LinkedIn | ✅ OAuth 2.0. 60-day token. Refresh tokens only for approved partners. | ⚠️ Member profile: self-serve. Company Page: needs Community Management API approval. | App-side (API accepts only `PUBLISHED`) | ⚠️ Company Pages only, with Community Management API. | ❌ Not available to general developers (UNVERIFIED as explicit statement) | ⚠️ Page statistics need Community Management API. Member post analytics need `r_member_postAnalytics`. |
| YouTube | ✅ Google OAuth 2.0 with refresh token. Google verification for public apps. | ✅ Video upload (resumable). 100 uploads/day per project. No community posts (pilot only). | App-side (native `publishAt` exists, not used in v1) | ✅ Read, reply, moderate. 50 quota units per write. | ❌ No API | ✅ YouTube Analytics API |
| X | ✅ OAuth 2.0 + PKCE. 2h token + refresh token. | ⚠️ **Paid per request.** Text, up to 4 images, or 1 GIF, or 1 video, polls. | App-side | ⚠️ Replies and hide-reply. Reading costs money per request. | ⚠️ DM endpoints exist, paid per request. Consent rules apply. | ⚠️ Public metrics; non-public metrics for own posts, last 30 days. Paid reads. |
| Threads | ✅ OAuth 2.0. 60-day token, refreshable. | ✅ Text, image, video, carousel, polls. 250 posts / 24h. Media at a public URL. | App-side | ✅ Read replies, reply, hide. 1,000 replies / 24h. | ❌ No DM API in the docs | ✅ Media and user insights |
| Pinterest | ✅ OAuth 2.0. 30-day token, 60-day rotating refresh token. | ⚠️ Pins and boards. Trial access is sandbox-only; Standard access needs a video demo review. | App-side | ❌ None found in the docs (UNVERIFIED as negative) | ❌ None found (UNVERIFIED as negative) | ✅ Pin and account analytics |
| WhatsApp Business | ⚠️ Not classic OAuth. Embedded Signup or System User token. | ❌ **Not a publishing platform.** No feed, Channels or Status API. | ❌ Not applicable | ❌ Not applicable | ⚠️ 1:1 messaging. 24h window; outside it only paid approved templates. | ⚠️ Delivery statuses only (no content analytics) |
| Telegram | ⚠️ No OAuth. Bot token from BotFather. | ✅ Bot must be channel/group admin. Text, photo, video, media group. | App-side | ⚠️ Only messages the bot receives as updates from a linked discussion group. No moderation suite. | ⚠️ Bot can chat only inside chats where it receives updates. | ❌ No analytics methods (UNVERIFIED as negative) |
| Reddit | ✅ OAuth 2.0. 1h token + permanent refresh token. | ⚠️ **Approval required before any API access; commercial use needs written approval.** | App-side | ⚠️ Possible in the API, endpoint details UNVERIFIED | ⚠️ `privatemessages` scope exists; chat status UNVERIFIED | ⚠️ Score and comment count only (UNVERIFIED) |

## 3. Rollout tiers

The roadmap connects platforms in this order. A platform is only switched on (feature flag `platforms.<name>.enabled`) after its approval steps are done.

| Tier | Platforms | Why |
|---|---|---|
| 1 — first release | Facebook Pages, Instagram, LinkedIn (member profile), YouTube | Core of any scheduler. Clear official APIs. One Meta app covers two platforms. |
| 2 — second release | Threads, LinkedIn Company Pages, Pinterest, Telegram, X | Threads reuses Meta patterns. LinkedIn Pages and Pinterest wait for review approval. X is technically simple but has a per-request cost, so it needs the usage-metering work first. |
| 3 — later, on demand | WhatsApp Business (inbox only), Reddit | WhatsApp is messaging-only with message fees and template approval. Reddit needs explicit approval for commercial use; build only after approval is granted. |

## 4. Approvals, paid access and account requirements

This is the list of things that take calendar time or money. Start them early (Phase 4).

| Platform | What is needed before real customers can use it |
|---|---|
| Meta (Instagram, Facebook, Threads, WhatsApp) | **Business Verification** of your company, then **App Review** for every permission (Advanced Access). Without it, the app works only for people who have a role on the Meta app. Privacy policy URL, data deletion callback or instructions URL, yearly Data Use Checkup. |
| Instagram | Customer account must be **Business or Creator**. Personal accounts cannot be connected. |
| Facebook | Customer must manage a **Page** with a suitable task (`CREATE_CONTENT`, `MODERATE` or `MANAGE`). |
| LinkedIn (member posting) | "Share on LinkedIn" product: self-serve. Limits: 150 requests/day per member, 100,000/day per app. |
| LinkedIn (Company Pages, comments, statistics) | **Community Management API**: only for registered legal organisations, verified business email, Page-verified app. Development tier first, then Standard tier with a screencast. A rejected app cannot re-apply (a new app is needed). Development access can only be requested on a **new app that has no other products** — so plan two LinkedIn apps if both member sharing and Pages are needed. |
| YouTube | Google OAuth consent screen verification for a public app. In "Testing" mode refresh tokens expire after 7 days. Default quota 10,000 units/day plus 100 `videos.insert` calls/day; a compliance audit is needed for more. |
| X | **Pay-per-usage credits** (no free tier on the pricing page). Example prices on 2026-11-28: create post $0.015, create post containing a URL $0.20, post read $0.005, DM create $0.015. The product must meter and cap this cost per workspace. |
| Pinterest | Business account. **Trial access**: 1,000 requests/day and pins are visible only to their creator. **Standard access** requires an upgrade request with a video demo. |
| WhatsApp Business | Dedicated phone number, display name approval, message templates approved by Meta, per-message fees (service and utility messages are charged again since 2026-10-01; 1,000 free service messages per number per month). |
| Telegram | None. Customer creates a bot with BotFather and adds it as admin to the channel or group. |
| Reddit | Request access under the Responsible Builder Policy and get **explicit written approval for commercial use** before any build work. |

## 5. Scheduling and each platform

Version 1 uses app-side scheduling for every platform (design in `PROJECT_ARCHITECTURE.md`).

| Platform | Native scheduling in the API | Used in v1? |
|---|---|---|
| Facebook Pages | Yes: `published=false` + `scheduled_publish_time` (10 minutes to 30 days ahead; Reels 10 minutes to 29 days) | No. Kept as a documented option for a later resilience improvement. |
| YouTube | Yes: `status.publishAt` with `privacyStatus=private` on a never-published video | No, same reason. |
| All others | No | — |

Reason for one model: users can edit or cancel until the last minute, the status model is the same for every platform, and there is one place to debug.

## 6. Integration architecture

```
src/lib/social/
├── types.ts                 # SocialAdapter interface, shared types, error classes
├── registry.ts              # getAdapter(platform) — the only way to reach an adapter
├── capabilities.ts          # static capability matrix used by UI and validation
├── oauth/
│   ├── state.ts             # create / verify OAuth state + PKCE verifier
│   └── tokens.ts            # load, decrypt, refresh, save credentials
├── http.ts                  # fetch wrapper: timeout, retries, rate-limit header parsing, redaction
├── errors.ts                # maps HTTP/platform errors to SocialError categories
├── facebook/
│   ├── adapter.ts           # implements SocialAdapter for Pages
│   ├── client.ts            # raw Graph API calls
│   ├── oauth.ts             # authorize URL, code exchange, long-lived token, page list
│   ├── publish.ts           # feed, photos, videos, reels
│   ├── comments.ts
│   ├── messages.ts
│   ├── insights.ts
│   ├── webhooks.ts          # signature check + payload normalisation
│   ├── mappers.ts           # platform JSON → internal types
│   └── constants.ts         # API version, limits, scopes
├── instagram/   (same shape)
├── threads/     (same shape, no messages.ts)
├── linkedin/    (same shape, no messages.ts)
├── youtube/     (same shape, no messages.ts)
├── x/
├── pinterest/   (publish + insights only)
├── telegram/    (no oauth.ts; bot-token connect flow)
├── whatsapp/    (messages + webhooks only)
└── reddit/
```

Rules:
- A platform folder never imports from another platform folder. Shared Meta helpers (Graph version, signature check) live in `src/lib/social/meta-shared/`.
- Files that a platform does not support are simply absent, and the capability matrix says `false`.
- All files start with `import 'server-only'`. Tokens never reach client code.

### 6.1 Adapter contract

```ts
// src/lib/social/types.ts (shape, not final code)
export type Platform =
  | 'instagram' | 'facebook' | 'linkedin' | 'youtube' | 'x'
  | 'threads' | 'pinterest' | 'whatsapp' | 'telegram' | 'reddit';

export interface PlatformCapabilities {
  publish: { text: boolean; image: boolean; video: boolean; carousel: boolean; story: boolean; poll: boolean; link: boolean };
  comments: { read: boolean; reply: boolean; hide: boolean; delete: boolean };
  messaging: { read: boolean; send: boolean; replyWindowHours: number | null };
  analytics: { account: boolean; post: boolean };
  webhooks: boolean;
  limits: { maxTextLength: number; maxMedia: number; maxHashtags?: number };
}

export interface SocialAdapter {
  platform: Platform;
  capabilities: PlatformCapabilities;

  // Connection
  getAuthorizationUrl(input: { state: string; codeChallenge?: string; redirectUri: string }): string;
  exchangeCode(input: { code: string; codeVerifier?: string; redirectUri: string }): Promise<TokenSet>;
  refreshToken?(credentials: Credentials): Promise<TokenSet>;
  listConnectableAccounts(tokens: TokenSet): Promise<ConnectableAccount[]>;
  revoke?(credentials: Credentials): Promise<void>;

  // Publishing — resumable so a multi-step upload can continue in a later run
  validatePost(input: PublishInput): ValidationIssue[];
  publish(ctx: AdapterContext, input: PublishInput, state: PublishState | null): Promise<PublishStepResult>;
  findRecentPost?(ctx: AdapterContext, fingerprint: PostFingerprint): Promise<ExternalPost | null>;

  // Engagement
  fetchComments?(ctx: AdapterContext, cursor: SyncCursor): Promise<Page<NormalisedComment>>;
  replyToComment?(ctx: AdapterContext, input: ReplyInput): Promise<ExternalRef>;
  setCommentHidden?(ctx: AdapterContext, id: string, hidden: boolean): Promise<void>;
  deleteComment?(ctx: AdapterContext, id: string): Promise<void>;
  fetchConversations?(ctx: AdapterContext, cursor: SyncCursor): Promise<Page<NormalisedConversation>>;
  sendMessage?(ctx: AdapterContext, input: SendMessageInput): Promise<ExternalRef>;

  // Analytics
  fetchAccountMetrics?(ctx: AdapterContext, range: DateRange): Promise<AccountMetrics[]>;
  fetchPostMetrics?(ctx: AdapterContext, externalPostIds: string[]): Promise<PostMetrics[]>;

  // Webhooks
  verifyWebhook?(rawBody: string, headers: Headers): boolean;
  parseWebhook?(rawBody: string): NormalisedEvent[];
}

// publish() returns one of:
//   { kind: 'done', externalPostId, externalPostUrl }
//   { kind: 'continue', state, retryAfterSeconds }      // e.g. video still processing
// and throws SocialError for failures.
```

### 6.2 Error categories

Every adapter converts platform errors to one `SocialError` with a category. The scheduler decides what to do from the category only.

| Category | Examples | Scheduler action |
|---|---|---|
| `auth` | Expired or revoked token, missing permission | Stop. Mark account `needs_reauth`. Notify. No retry. |
| `rate_limit` | HTTP 429, Meta codes 4/17/32/613/80001/80002 | Retry after the reset time given by the platform. |
| `validation` | Text too long, bad aspect ratio, unsupported type | Stop. Permanent failure. Show the reason. |
| `media` | Media URL not reachable, processing failed | Retry up to the limit, then permanent failure. |
| `platform` | HTTP 5xx from the platform | Retry with backoff. |
| `network` | Timeout, DNS, connection reset | Retry with backoff. Outcome may be unknown → verification step. |
| `quota` | YouTube daily quota used up, X spend cap reached | Retry after the quota window resets. Notify admins. |
| `unknown` | Anything else | Retry once, then permanent failure. |

### 6.3 Media delivery to platforms

Media files live in a private Supabase Storage bucket.

| Platform need | How the adapter supplies media |
|---|---|
| Public URL required (Instagram, Threads, Facebook `url` / `file_url`, Telegram by URL) | A Supabase **signed URL** with a short lifetime (default 60 minutes), created at publish time. |
| Upload of bytes required (LinkedIn images/videos, YouTube, X chunked upload, Pinterest video) | The adapter streams the file from Storage to the platform in chunks. Long uploads save progress in `scheduled_posts.platform_state` and continue in the next run. |

Vercel functions accept at most a 4.5 MB request body, so browsers upload **directly to Supabase Storage**, never through a Next.js route.

## 7. Platform details

Each subsection lists what the adapter needs. "Complexity" is the estimated build effort: Low, Medium, High.

### 7.1 Instagram

- **Docs:** https://developers.facebook.com/docs/instagram-platform/overview
- **Two login options:**
  - *Instagram Login* (`graph.instagram.com`): no Facebook Page needed. Simplest onboarding.
  - *Facebook Login* (`graph.facebook.com`): requires a linked Page. Adds hashtag search, `story_insights` and mentions webhooks.
  - **Decision:** build Instagram Login first. Add the Facebook Login path only if a needed feature requires it.
- **Eligibility:** Business or Creator accounts only.
- **OAuth (Instagram Login):** authorize `https://www.instagram.com/oauth/authorize` → POST `https://api.instagram.com/oauth/access_token` (short-lived) → GET `https://graph.instagram.com/access_token?grant_type=ig_exchange_token` (60 days) → refresh with `/refresh_access_token?grant_type=ig_refresh_token` (token must be at least 24h old and not expired).
- **Scopes:** `instagram_business_basic`, `instagram_business_content_publish`, `instagram_business_manage_comments`, `instagram_business_manage_messages`, `instagram_business_manage_insights`. All need Advanced Access for accounts you do not own.
- **Publishing:** `POST /{ig-id}/media` (create container) → poll `status_code` → `POST /{ig-id}/media_publish`. Carousel up to 20 items. Containers expire after 24h.
- **Limits:** the official pages disagree (one says 100 posts / 24h, three say 50). **Never hardcode.** Read `GET /{ig-id}/content_publishing_limit` before publishing and plan for 50. Image: JPEG, 8 MB, aspect 4:5 to 1.91:1. Reels: MP4/MOV, 3 s–15 min, 300 MB. Story video: up to 60 s, 100 MB. Caption: 2,200 characters, 30 hashtags, 20 mentions.
- **Not possible:** link or poll stickers on Stories; editing a published post; personal accounts.
- **Comments:** `GET /{media}/comments`, `POST /{comment}/replies`, hide, delete. Webhook fields `comments`, `live_comments`, `mentions`.
- **Messaging:** user must write first; 24h window; `human_agent` tag extends to 7 days and needs review. Private reply to a comment: one message within 7 days.
- **Insights:** `reach`, `views`, `accounts_engaged`, `total_interactions`, `likes`, `comments`, `saves`, `shares`, `follows_and_unfollows`. `impressions` is deprecated: use `views`. Account metrics are kept 90 days, Story metrics 24h. Data can lag up to 48h. Some metrics need 100+ followers.
- **Rate limit:** `4800 × impressions` calls per 24h; header `X-Business-Use-Case-Usage`.
- **Complexity:** High (container flow, review process, messaging rules).

### 7.2 Facebook Pages

- **Docs:** https://developers.facebook.com/docs/pages-api/overview
- **Graph version on research date:** v27.0. About three releases a year, each supported about two years. Keep the version in one constant.
- **Eligibility:** Pages only. The Groups API was removed on 2024-04-22. Personal-timeline publishing: UNVERIFIED, treat as not supported.
- **OAuth:** `https://www.facebook.com/v27.0/dialog/oauth` → code exchange → `fb_exchange_token` for a ~60-day user token → `/me/accounts` for Page tokens. Long-lived Page tokens have no expiry date but can be invalidated. There is no refresh token: on failure the user reconnects.
- **Permissions:** `pages_show_list`, `pages_manage_posts`, `pages_read_engagement`, `pages_manage_engagement`, `pages_read_user_engagement`, `pages_manage_metadata` (webhooks), `pages_messaging` (Messenger), `read_insights`.
- **Publishing:** text/link `POST /{page}/feed`; photo `POST /{page}/photos`; video `graph-video.facebook.com/.../{page}/videos` (resumable); Reels `POST /{page}/video_reels` (3–90 s, 9:16, 30 API posts / 24h). Polls: UNVERIFIED, treat as not supported.
- **Comments:** `GET`/`POST /{post}/comments`, hide with `is_hidden=true`, delete.
- **Messaging (Messenger):** 24h window, `HUMAN_AGENT` tag for 7 days, automation disclosure where the law requires.
- **Insights:** `GET /{page}/insights`. `page_impressions`, `post_impressions`, `page_fans` were deprecated on 2025-11-15; use `page_media_view`, `post_media_view`, `page_follows`. More metrics were scheduled for removal by 2026-06-15: check the deprecated-metrics page before building.
- **Rate limit:** `4800 × engaged users` per 24h for Pages; headers `X-App-Usage`, `X-Business-Use-Case-Usage`.
- **Webhooks:** subscribe with `POST /{page}/subscribed_apps`; field `feed` for comments, `messages` for Messenger.
- **Complexity:** Medium.

### 7.3 Meta webhooks and compliance (shared)

- **Verification handshake:** GET with `hub.mode=subscribe`, `hub.verify_token`, `hub.challenge` → check the token and echo the challenge.
- **Signature:** header `X-Hub-Signature-256: sha256=<hex>`. Compute HMAC-SHA256 of the **raw request body** with the App Secret and compare in constant time. (The doc page states "payload and App Secret"; HMAC over the raw body is the standard implementation.)
- Reply `200` quickly. Meta retries for up to 36 hours and may batch up to 1,000 updates. Events can repeat: de-duplicate.
- **Data deletion:** provide a data deletion callback URL (POST `signed_request`, return `{ url, confirmation_code }`) or an instructions URL.
- **Deauthorize callback:** optional; payload format UNVERIFIED.

### 7.4 Threads

- **Docs:** https://developers.facebook.com/docs/threads/overview
- **OAuth:** `https://threads.com/oauth/authorize` → POST `https://graph.threads.com/oauth/access_token` → `th_exchange_token` (60 days) → `th_refresh_token`.
- **Scopes:** `threads_basic`, `threads_content_publish`, `threads_read_replies`, `threads_manage_replies`, `threads_manage_insights`, `threads_delete`, `threads_manage_mentions`.
- **Publishing:** `POST /{user}/threads` → wait about 30 s → `POST /{user}/threads_publish`. Text 500 characters and up to 5 links; image JPEG/PNG 8 MB; video up to 300 s, 1 GB; carousel 2–20 items; polls on text-only posts.
- **Limits (rolling 24h):** 250 posts, 1,000 replies, 100 deletes. Check `GET /{user}/threads_publishing_limit`.
- **Replies:** read, reply, hide (`manage_reply?hide=true`). Webhooks `replies`, `mentions`, `publish`, `delete` need a verified business.
- **Messaging:** none.
- **Insights:** media `views`, `likes`, `replies`, `reposts`, `quotes`, `shares`; user `views`, `followers_count`, and more.
- **Complexity:** Medium.

### 7.5 WhatsApp Business (Cloud API)

- **Docs:** https://developers.facebook.com/docs/whatsapp/cloud-api/overview
- **Role in SocialFlow:** unified inbox channel only. It is **not** shown in the composer. There is no official API for feed posts, Channels or Status.
- **Auth:** Embedded Signup (code → Business Integration System User token) for customers; System User token for the developer's own number.
- **Permissions:** `whatsapp_business_messaging`, `whatsapp_business_management`. App Review and Advanced Access are required to serve customers.
- **Rules:** users must opt in. Free-form replies only inside the 24h customer service window. Outside it, only approved templates, which cost money.
- **Pricing:** per message (since 2025-07-01). Service messages and in-window utility templates are charged again since 2026-10-01, with 1,000 free service messages per number per month.
- **Limits:** tiers of 250 / 2,000 / 10,000 / 100,000 / unlimited unique users per 24h for business-initiated messages; 80 messages/s default throughput; one message per 6 s to the same user.
- **Complexity:** High (onboarding, templates, cost metering). Tier 3.

### 7.6 LinkedIn

- **Docs:** https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api
- **OAuth:** authorize `https://www.linkedin.com/oauth/v2/authorization`, token `https://www.linkedin.com/oauth/v2/accessToken`. Access token 60 days. Refresh tokens (365 days, fixed) only for approved Marketing Developer Platform partners; otherwise the member re-authorises. PKCE: UNVERIFIED.
- **Versioning:** headers `Linkedin-Version: YYYYMM` and `X-Restli-Protocol-Version: 2.0.0`. Monthly releases, each supported at least 12 months. Latest on research date: `202611`. A missing or sunset version is an error, so the version constant needs a review reminder every 6 months.
- **Publishing:** `POST https://api.linkedin.com/rest/posts`. Text, image, video, document, article, multi-image, poll. No organic carousel. Article posts need the title, description and thumbnail supplied by the app (no URL scraping). Only `lifecycleState: PUBLISHED` is accepted at creation.
- **Images:** `POST /rest/images?action=initializeUpload` → upload to `uploadUrl` → use the `urn:li:image:…`. Videos API flow: UNVERIFIED, read the Videos API page before building.
- **Scopes:** member `w_member_social` (self-serve; the self-serve doc still shows the legacy `/v2/ugcPosts` endpoint — confirm which endpoint the product grants). Organisation `w_organization_social`, `r_organization_social`, `rw_organization_admin` (Community Management API). The Comments page uses `_feed` scope names (`w_organization_social_feed`, `r_organization_social_feed`): confirm which names the app is granted.
- **Comments:** `/rest/socialActions/{urn}/comments` — get, create, reply, edit, delete. Company Pages only in practice (`r_member_social` is closed).
- **Analytics:** Page `organizationalEntityShareStatistics` (rolling 12 months). Member `memberCreatorPostAnalytics` with `r_member_postAnalytics`.
- **Webhooks:** organisation social action notifications (likes, comments, shares, mentions) for Pages.
- **Messaging:** none.
- **Complexity:** Medium for member posting; High for Pages (approval process).

### 7.7 YouTube

- **Docs:** https://developers.google.com/youtube/v3 · https://developers.google.com/youtube/analytics
- **OAuth:** `https://accounts.google.com/o/oauth2/v2/auth` with `access_type=offline` → `https://oauth2.googleapis.com/token`. Access token about 1 hour; refresh token long-lived (expires after 6 months unused; after 7 days if the consent screen is in Testing mode).
- **Scopes:** `youtube.upload`, `youtube.force-ssl` (comments), `youtube.readonly`, `yt-analytics.readonly`.
- **Publishing:** resumable upload to `https://www.googleapis.com/upload/youtube/v3/videos`. Shorts have no separate endpoint or flag in the API; the app does not promise "publish as Short". Community posts: pilot partners only → not supported.
- **Quota:** 10,000 units/day. Separate buckets: 100 `videos.insert` and 100 `search.list` calls per day. Comment writes, `videos.update` and `thumbnails.set` cost 50 units each. The app keeps a per-day quota counter and refuses new work before the quota is exhausted.
- **Private lock:** since 2026-11-02 unverified projects are no longer forced to private uploads. The compliance audit is now only for extra quota.
- **Comments:** `commentThreads.list/insert`, `comments.list/insert`, `comments.setModerationStatus`.
- **Analytics:** `GET https://youtubeanalytics.googleapis.com/v2/reports?ids=channel==MINE` — views, watch time, average view duration, subscribers gained, likes.
- **Push:** PubSubHubbub for upload and title/description changes only. Comments are polled.
- **Complexity:** High (large resumable uploads inside serverless time limits, quota control).

### 7.8 X

- **Docs:** https://docs.x.com/x-api/getting-started/pricing
- **OAuth:** OAuth 2.0 authorization code + PKCE. Authorize `https://x.com/i/oauth2/authorize`, token `https://api.x.com/2/oauth2/token`. Access token 2 hours; refresh token with `offline.access`.
- **Scopes:** `tweet.read`, `tweet.write`, `tweet.moderate.write`, `users.read`, `media.write`, `dm.read`, `dm.write`, `offline.access`.
- **Cost:** pay-per-usage credits. Every read and write costs money (see section 4). A post containing a URL costs far more than a plain post. Requirements for this adapter: per-workspace spend counter, configurable cap, and a clear warning in the composer.
- **Publishing:** `POST /2/tweets`; up to 4 photos or 1 GIF or 1 video; polls. Media: `POST /2/media/upload/initialize` → `append` → `finalize` → status. Image 5 MB, GIF 15 MB.
- **Rate limits:** 100 posts / 15 min per user; 10,000 / 24h per app. Headers `x-rate-limit-limit`, `x-rate-limit-remaining`, `x-rate-limit-reset`.
- **Comments:** replies via `in_reply_to_tweet_id`; read via mentions or search (paid reads); hide replies.
- **DMs:** endpoints exist; 15 per 15 min. Policy: get explicit consent before automated replies or DMs.
- **Policy:** no identical or near-identical content across multiple accounts; automated accounts must be labelled. The composer warns when the same text targets several X accounts.
- **Analytics:** `public_metrics`; `non_public_metrics` / `organic_metrics` for own posts, last 30 days.
- **Complexity:** Medium technically; High commercially (cost).

### 7.9 Pinterest

- **Docs:** https://developers.pinterest.com/docs/getting-started/set-up-authentication-and-authorization/
- **OAuth:** authorize `https://www.pinterest.com/oauth/`, token `https://api.pinterest.com/v5/oauth/token`. Access token 30 days; refresh token 60 days and **rotated on every refresh** (always store the new one).
- **Scopes:** `boards:read`, `boards:write`, `pins:read`, `pins:write`, `user_accounts:read`.
- **Eligibility:** apps registered on or after 2026-09-14 may get `403 PINNER_DATA_ACCESS_DENIED` for non-business users → require a Pinterest business account.
- **Publishing:** `POST /v5/pins` (a board is required), boards create. Video: `POST /v5/media` → upload → poll → create pin with `video_id` and a cover image. Multi-image pins: UNVERIFIED.
- **Access:** Trial = sandbox (pins visible only to the creator). Standard = 100 requests/second per user after review.
- **Analytics:** `/pins/{id}/analytics`, `/user_account/analytics` — `IMPRESSION`, `SAVE`, `PIN_CLICK`, `OUTBOUND_CLICK`. Required scopes: UNVERIFIED.
- **Comments, messaging, webhooks:** none found.
- **Complexity:** Low to Medium.

### 7.10 Telegram

- **Docs:** https://core.telegram.org/bots/api
- **Connection (no OAuth):** the user creates a bot with BotFather, pastes the bot token in SocialFlow, and adds the bot as an admin (with `can_post_messages`) to the channel or group. SocialFlow validates with `getMe` and `getChat`, encrypts the token, and sets a webhook.
- **Publishing:** `sendMessage` (up to 4,096 characters), `sendPhoto` (10 MB), `sendVideo` (50 MB), `sendMediaGroup` (2–10 items); captions up to 1,024 characters. By URL: 5 MB photos, 20 MB other files.
- **Limits:** about 1 message/second per chat, 20 messages/minute per group, about 30 messages/second overall.
- **Webhooks:** `setWebhook` with `secret_token`; Telegram sends it back in `X-Telegram-Bot-Api-Secret-Token`. Each connected bot gets its own random secret.
- **Comments / inbox:** only what the bot receives as updates (private chats with the bot, linked discussion groups).
- **Analytics:** none.
- **Complexity:** Low.

### 7.11 Reddit

- **Docs:** https://www.reddit.com/dev/api · https://support.reddithelp.com/hc/en-us/articles/42728983564564-Responsible-Builder-Policy
- **Status:** the official pages could not be fetched during research. Most details below are **UNVERIFIED** and come from the archived official wiki or search snippets.
- **Gate:** API access must be requested and approved; commercial use needs explicit written approval. **Do not start this adapter before written approval exists.**
- **OAuth:** authorize `https://www.reddit.com/api/v1/authorize`, token `https://www.reddit.com/api/v1/access_token`, `duration=permanent` for a refresh token. Access token 1 hour. API base `https://oauth.reddit.com`.
- **Scopes:** `identity`, `submit`, `read`, `edit`, `privatemessages`, `history`, `mysubreddits`.
- **Required User-Agent:** `<platform>:<app ID>:<version> (by /u/<username>)`.
- **Rate limit:** 100 queries/minute per OAuth client (snippet). Headers `X-Ratelimit-Used`, `X-Ratelimit-Remaining`, `X-Ratelimit-Reset`.
- **Product rule:** every subreddit has its own self-promotion rules. The composer requires the user to pick a subreddit and shows a reminder to follow its rules. No bulk cross-posting.
- **Complexity:** Medium technically; blocked by approval.

## 8. Token lifetime and refresh summary

| Platform | Access token | Refresh | What the refresh job does |
|---|---|---|---|
| Instagram | 60 days | Refresh endpoint (token ≥ 24h old) | Refresh when fewer than 10 days remain |
| Facebook | Page token: no fixed expiry | None | Validate weekly; on failure mark `needs_reauth` |
| Threads | 60 days | Refresh endpoint | Refresh when fewer than 10 days remain |
| LinkedIn | 60 days | Partners only | Warn at 14 and 3 days; user reconnects |
| YouTube | ~1 hour | Refresh token | Refresh on demand before each call |
| X | 2 hours | Refresh token | Refresh on demand before each call |
| Pinterest | 30 days | 60-day rotating refresh token | Refresh when fewer than 7 days remain; store the rotated token |
| Reddit | 1 hour | Permanent refresh token | Refresh on demand |
| Telegram | Bot token, no expiry | — | Validate weekly with `getMe` |
| WhatsApp | System User token, long-lived | — | Validate weekly |

"Refresh on demand" uses a database lock per account so two function instances never refresh the same token at the same time (important for rotating refresh tokens).

## 9. Official references used

| Topic | URL |
|---|---|
| Graph API changelog and versions | https://developers.facebook.com/docs/graph-api/changelog |
| Meta access levels | https://developers.facebook.com/docs/graph-api/overview/access-levels |
| Meta rate limiting | https://developers.facebook.com/docs/graph-api/overview/rate-limiting |
| Meta webhooks | https://developers.facebook.com/docs/graph-api/webhooks/getting-started |
| Meta long-lived tokens | https://developers.facebook.com/docs/facebook-login/guides/access-tokens/get-long-lived |
| Meta data deletion callback | https://developers.facebook.com/docs/development/create-an-app/app-dashboard/data-deletion-callback |
| Instagram platform overview | https://developers.facebook.com/docs/instagram-platform/overview |
| Instagram content publishing | https://developers.facebook.com/docs/instagram-platform/content-publishing |
| Instagram publishing limit | https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/content_publishing_limit |
| Instagram insights | https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/insights |
| Pages API posts | https://developers.facebook.com/docs/pages-api/posts |
| Facebook Reels publishing | https://developers.facebook.com/docs/video-api/guides/reels-publishing |
| Page insights deprecated metrics | https://developers.facebook.com/docs/platforminsights/page/deprecated-metrics |
| Messenger Platform | https://developers.facebook.com/docs/messenger-platform/overview |
| Threads API | https://developers.facebook.com/docs/threads/overview |
| WhatsApp pricing | https://developers.facebook.com/docs/whatsapp/pricing |
| WhatsApp messaging limits | https://developers.facebook.com/docs/whatsapp/messaging-limits |
| LinkedIn Posts API | https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api |
| LinkedIn versioning | https://learn.microsoft.com/en-us/linkedin/marketing/versioning |
| LinkedIn Community Management review | https://learn.microsoft.com/en-us/linkedin/marketing/community-management-app-review |
| LinkedIn Share on LinkedIn | https://learn.microsoft.com/en-us/linkedin/consumer/integrations/self-serve/share-on-linkedin |
| LinkedIn refresh tokens | https://learn.microsoft.com/en-us/linkedin/shared/authentication/programmatic-refresh-tokens |
| YouTube quota costs | https://developers.google.com/youtube/v3/determine_quota_cost |
| YouTube revision history | https://developers.google.com/youtube/v3/revision_history |
| YouTube videos.insert | https://developers.google.com/youtube/v3/docs/videos/insert |
| YouTube Analytics reports | https://developers.google.com/youtube/analytics/reference/reports/query |
| Google OAuth 2.0 | https://developers.google.com/identity/protocols/oauth2 |
| X pricing | https://docs.x.com/x-api/getting-started/pricing |
| X rate limits | https://docs.x.com/x-api/fundamentals/rate-limits |
| X OAuth 2.0 | https://docs.x.com/fundamentals/authentication/oauth-2-0/authorization-code |
| X developer policy | https://docs.x.com/developer-terms/policy |
| Pinterest auth | https://developers.pinterest.com/docs/getting-started/set-up-authentication-and-authorization/ |
| Pinterest access tiers | https://developers.pinterest.com/docs/key-concepts/access-tiers/ |
| Telegram Bot API | https://core.telegram.org/bots/api |
| Telegram bots FAQ (limits) | https://core.telegram.org/bots/faq |
| Reddit Data API wiki | https://support.reddithelp.com/hc/en-us/articles/16160319875092-Reddit-Data-API-Wiki |
| Reddit Responsible Builder Policy | https://support.reddithelp.com/hc/en-us/articles/42728983564564-Responsible-Builder-Policy |
