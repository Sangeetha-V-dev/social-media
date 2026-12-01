# SocialFlow AI — Social API Integrations

> Part of the SocialFlow AI blueprint. Read `PROJECT_CREATION_BLUEPRINT.md` first.
> All facts were read from official developer documentation on **2026-11-28**. Platform rules change often: re-check the linked page before building each adapter.
> Items marked **UNVERIFIED** could not be confirmed on an official page and must be checked before they are relied on.
>
> **Status on 2026-11-30.** Adapters are built for the four Tier 1 platforms: Facebook Pages, Instagram, LinkedIn (member profile) and YouTube. Their facts were re-read on official pages on **2026-11-29** while the adapters were written; where that reading differs from the 2026-11-28 research, this document now states the newer reading and says so. Threads, X, Pinterest, Telegram, WhatsApp and Reddit are **not built**; their sections are the original research and were not re-checked.
> **No adapter has been run against a real platform.** There are no real platform apps or credentials yet. Everything is tested with recorded fixtures and a mock platform server (section 6.5). Section 10 lists what must be confirmed on a real app before launch.
> The project has no `src/` directory: the adapters are in `lib/social/` at the repository root.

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
| LinkedIn | ✅ OAuth 2.0. 60-day token. Refresh tokens only for approved partners. | ⚠️ Member profile: self-serve. Company Page: needs Community Management API approval. | App-side (API accepts only `PUBLISHED`) | ⚠️ Company Pages only, with Community Management API. No hide-comment endpoint. | ❌ The Messages API is restricted to approved partners and forbids automated sends | ⚠️ Page statistics need Community Management API. Member post analytics need `r_member_postAnalytics`. |
| YouTube | ✅ Google OAuth 2.0 with refresh token. Google verification for public apps. | ✅ Video upload (resumable). 100 uploads/day per project. No community posts (pilot only). | App-side (native `publishAt` exists, not used in v1) | ✅ Read, reply, moderate. 50 quota units per write. | ❌ No API | ✅ YouTube Analytics API |
| X | ✅ OAuth 2.0 + PKCE. 2h token + refresh token. | ⚠️ **Paid per request.** Text, up to 4 images, or 1 GIF, or 1 video, polls. | App-side | ⚠️ Replies and hide-reply. Reading costs money per request. | ⚠️ DM endpoints exist, paid per request. Consent rules apply. | ⚠️ Public metrics; non-public metrics for own posts, last 30 days. Paid reads. |
| Threads | ✅ OAuth 2.0. 60-day token, refreshable. | ✅ Text, image, video, carousel, polls. 250 posts / 24h. Media at a public URL. | App-side | ✅ Read replies, reply, hide. 1,000 replies / 24h. | ❌ No DM API in the docs | ✅ Media and user insights |
| Pinterest | ✅ OAuth 2.0. 30-day token, 60-day rotating refresh token. | ⚠️ Pins and boards. Trial access is sandbox-only; Standard access needs a video demo review. | App-side | ❌ None found in the docs (UNVERIFIED as negative) | ❌ None found (UNVERIFIED as negative) | ✅ Pin and account analytics |
| WhatsApp Business | ⚠️ Not classic OAuth. Embedded Signup or System User token. | ❌ **Not a publishing platform.** No feed, Channels or Status API. | ❌ Not applicable | ❌ Not applicable | ⚠️ 1:1 messaging. 24h window; outside it only paid approved templates. | ⚠️ Delivery statuses only (no content analytics) |
| Telegram | ⚠️ No OAuth. Bot token from BotFather. | ✅ Bot must be channel/group admin. Text, photo, video, media group. | App-side | ⚠️ Only messages the bot receives as updates from a linked discussion group. No moderation suite. | ⚠️ Bot can chat only inside chats where it receives updates. | ❌ No analytics methods (UNVERIFIED as negative) |
| Reddit | ✅ OAuth 2.0. 1h token + permanent refresh token. | ⚠️ **Approval required before any API access; commercial use needs written approval.** | App-side | ⚠️ Possible in the API, endpoint details UNVERIFIED | ⚠️ `privatemessages` scope exists; chat status UNVERIFIED | ⚠️ Score and comment count only (UNVERIFIED) |

### 2.1 What is built

The table above is what the official APIs offer. This is what the app has built on top of them (`PLATFORM_CAPABILITIES` in `lib/social/capabilities.ts` is the source; a capability is `false` when the API does not offer it **or** the app has not built it).

| Platform | Connect | Publishing built | Comments built | Messaging built | Analytics built | Webhooks built |
|---|---|---|---|---|---|---|
| Facebook Pages | Yes | Text, link, one photo, several photos (app-side cap 10), one video, Reel. Not built: Page stories. Not in the API: polls, Groups, personal timelines. | Read, reply, hide, delete | Read and send text (24h window). Not built: the 7-day human-agent extension, attachments. | Account and post | `feed`, `messages`, `message_echoes`; subscribed per Page on connect |
| Instagram (Instagram Login) | Yes | One image, image carousel (2–20), Reel, Story (image or video). Not built: video inside a carousel, resumable upload. Not in the API: text-only posts, clickable links. | Read, reply, hide, delete | Read and send text (24h window). Not built: human-agent extension, private reply to a comment, attachments. | Account and post | `comments`, `messages`; subscribed per account on connect |
| LinkedIn (member profile) | Yes (member only) | Text, article link (needs a title), one image, multi-image (2–20). Not built: video, documents, polls. | Code exists for Company Pages; refuses a member profile. **Unreachable today**, because a Company Page cannot be connected. | None | Member post metrics need `r_member_postAnalytics`, which the self-serve connect does not request, so a connected member has none. Company Page statistics: code exists, unreachable. | Signature check and parser exist for Company Page notifications; unreachable today |
| YouTube | Yes | One video (resumable upload). Not offered: "publish as Short", community posts, native `publishAt`. | Read (polled), reply, hide (hold for review), delete (reject) | None (no API) | Channel per day and per video | The endpoint answers the hub challenge and verifies and parses notifications, but **nothing subscribes a channel to the hub** and a received notification is stored in `webhook_events` but changes nothing else. Not functional end to end. |

Capabilities are narrowed per connected account from the scopes that were really granted (`deriveCapabilities`), and stored in `social_accounts.capabilities`.

## 3. Rollout tiers

The roadmap connects platforms in this order. A platform is only switched on after its approval steps are done. As built, the switch is the environment variable `ENABLED_PLATFORMS` (a comma-separated list of platform ids, read through `config/env.ts`; missing means no platform is enabled). A platform is available when it has an adapter **and** is in that list (`lib/social/registry.ts`). A platform that is switched off answers exactly like one that does not exist. Only Tier 1 has adapters.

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

As built (only the four Tier 1 folders exist; `threads/`, `x/`, `pinterest/`, `telegram/`, `whatsapp/` and `reddit/` were not created):

```
lib/social/
├── types.ts                 # SocialAdapter interface, shared types, the Secret token wrapper
├── registry.ts              # getAdapter(platform) — the only way to reach an adapter; PLATFORM_USES_PKCE
├── capabilities.ts          # capability matrix + deriveCapabilities(platform, grantedScopes)
├── errors.ts                # SocialApiError, error text sanitising, HTTP status → category
├── http.ts                  # socialFetch: timeout, log redaction, rate-limit headers, test override. No retries.
├── parse.ts                 # Zod response parsing, date helpers
├── publish-outcome.ts       # runPublishStep: one publish step → done / continue / retryable / permanent / unknown_outcome
├── validation.ts            # small helpers shared by every validatePost
├── oauth/
│   ├── pkce.ts              # state, verifier and challenge generation, state hash
│   ├── state.ts             # create / consume the single-use OAuth state
│   └── tokens.ts            # THE ONLY module that decrypts tokens: store, load, refresh (with lock), pending selection
├── meta-shared/
│   ├── graph.ts             # Graph version, Meta error mapping, usage headers
│   ├── webhooks.ts          # signature check, handshake, signed_request, messaging events
│   └── messaging.ts         # Conversations API + Send API (Messenger and Instagram)
├── facebook/
│   ├── index.ts             # the adapter object (there is no adapter.ts)
│   ├── client.ts            # raw Graph API calls
│   ├── oauth.ts             # authorize URL, code exchange, long-lived token, Page list, Page token check
│   ├── publish.ts           # feed, photos, videos, reels, findRecentPost
│   ├── comments.ts
│   ├── messages.ts
│   ├── insights.ts
│   ├── webhooks.ts          # signature check, payload normalisation, subscribe / unsubscribe
│   ├── mappers.ts           # Zod schemas, platform JSON → internal types
│   └── constants.ts         # hosts, limits, scopes, metric names
├── instagram/   (same shape)
├── linkedin/    (same shape, no messages.ts)
├── youtube/     (same shape, no messages.ts)
└── testing/                 # test-env.ts, fake-admin.ts (unit-test helpers)
```

Rules:
- A platform folder never imports from another platform folder. Shared Meta helpers live in `lib/social/meta-shared/`.
- Files that a platform does not support are simply absent, and the capability matrix says `false`.
- All files start with `import "server-only"`. Tokens never reach client code. A decrypted token only exists wrapped in `Secret` (`String(secret)`, `JSON.stringify` and `console.log` give `[REDACTED]`; only `reveal()` returns the value).
- `socialFetch` in `http.ts` is the only place adapters call `fetch`. It does **not** retry: the scheduler owns retries, so a publish request is never sent twice from here. Redirects are not followed.
- Every JSON response of a platform is parsed with a Zod schema before it is used. The YouTube push feed (Atom XML) is read with strict patterns instead.

### 6.1 Adapter contract

The interface below is the one in `lib/social/types.ts`. As built, `Platform` is `PlatformId` from `config/platforms.ts`, `TokenSet` and `AdapterContext` carry the access token as a `Secret`, and failures are thrown as `SocialApiError`. The scheduler never calls `publish()` directly: it calls `runPublishStep()` (`publish-outcome.ts`), which validates on the first step and never throws.

```ts
// lib/social/types.ts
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
// and throws SocialApiError for failures.
```

Which optional methods each adapter has:

| Method | Facebook | Instagram | LinkedIn | YouTube |
|---|---|---|---|---|
| `refreshToken` | — (Page tokens do not expire) | Yes | Yes (works only when a refresh token was stored, i.e. approved partners) | Yes |
| `revoke` | — | — | — | Yes |
| `findRecentPost` | Yes | Yes | — | Yes |
| `fetchComments`, `replyToComment`, `deleteComment` | Yes | Yes | Yes (Company Pages only) | Yes |
| `setCommentHidden` | Yes | Yes | — | Yes |
| `fetchConversations`, `sendMessage` | Yes | Yes | — | — |
| `fetchAccountMetrics`, `fetchPostMetrics` | Yes | Yes | Yes (see 2.1) | Yes |
| `verifyWebhook`, `parseWebhook` | Yes | Yes | Yes | Yes |

Why some are absent: Facebook has no revoke that fits (`DELETE /{user-id}/permissions` needs the user token, which is not stored, and would remove the app for every Page of that person in every workspace). Instagram Login and LinkedIn document no revoke endpoint. A LinkedIn member's own posts cannot be listed (`r_member_social` is closed), so an unknown publishing outcome on LinkedIn always goes to a person. LinkedIn has no hide-comment endpoint.

### 6.2 Error categories

Every adapter converts platform errors to one `SocialApiError` with a category. The scheduler decides what to do from the category only. The retry schedule is in `lib/utils/retry.ts`; no category retries once the attempt count reaches `max_attempts` (default 5).

| Category | Examples as mapped in the code | Scheduler action |
|---|---|---|
| `auth` | HTTP 401. Meta codes 102, 190 and 200–299 (a permission is missing or was removed). Google reasons `authError`, `expired`, `authorizationRequired`, `youtubeSignupRequired`, `insufficientPermissions`, `invalid_grant`. A refused grant on the LinkedIn token endpoint. | Stop. Permanent. The account becomes `needs_reauth`. No retry. |
| `rate_limit` | HTTP 429. Meta codes 4, 17, 32, 341, 613, 80001, 80002, 80006 and 368 (temporary policy block). Google `rateLimitExceeded`, `userRateLimitExceeded`. Instagram publishing limit reached (read from `content_publishing_limit`). | Retry at the platform's reset time, at least 1 minute; 15 minutes when the platform gave none. Meta sends no `Retry-After`: the wait comes from `estimated_time_to_regain_access` in `X-Business-Use-Case-Usage`. |
| `validation` | HTTP 4xx without a more specific code (including **403**, see below). Meta codes 100, 506 (duplicate post) and 10. LinkedIn `VERSION_MISSING`, `NONEXISTENT_VERSION`, HTTP 426. A post that breaks a documented limit (checked before anything is sent). | Stop. Permanent failure. Show the reason. |
| `media` | The file could not be read from Storage. Instagram container `ERROR` / `EXPIRED` or still processing after 15 polls. Facebook Reel processing failed or still processing after 20 polls. A LinkedIn image upload that was refused. | Up to 3 retries: 2, 10, 30 minutes. |
| `platform` | HTTP 5xx. Meta codes 1, 2 or `is_transient`. Google `backendError`. A response that does not match the documented shape. | Retry after 1, 5, 15, 60 minutes, each ±20%. |
| `network` | Timeout (30 s; 120 s for uploads), connection failure, a body cut off. | Same as `platform`, unless the outcome is unknown (below). |
| `quota` | Google `quotaExceeded`, `dailyLimitExceeded`, `uploadLimitExceeded`. | Retry at the next midnight Pacific Time. |
| `unknown` | Anything else; stored credentials that cannot be read. | Retry once after 5 minutes, then permanent failure. |

Differences from the original design, found while building:
- **HTTP 403 is not `auth`.** Platforms also use 403 for quota and policy blocks, and `auth` would wrongly ask the person to reconnect. Each platform's mapper decides from its own error code.
- **Meta code 10 is not `auth`.** Meta also uses it for "outside the messaging window" and "not enough story viewers", which a reconnect does not fix.
- **Unknown outcome.** The one request of a flow that makes content public (or sends a message) is marked `commit`. If it gets no answer, a cut-off body, an unreadable success body, or **HTTP 502 / 504** (a gateway answered; the platform may have processed it), the error carries `outcomeUnknown` and the job goes to `needs_verification`. It is never retried blindly. An Instagram container that reports `PUBLISHED` before our publish call was answered is treated the same way.
- Error messages are sanitised before they are stored or logged: bearer tokens, `access_token=` style parameters and the query string of any URL are replaced with `[REDACTED]`.

### 6.3 Media delivery to platforms

Media files live in a private Supabase Storage bucket. The publisher creates a fresh **signed URL** for every file at publish time (`features/scheduler/publish-input.ts`) and hands it to the adapter.

| Platform | How the adapter supplies media |
|---|---|
| Facebook | The platform fetches the file itself: `url` on `/photos`, `file_url` on `/videos`, the `file_url` header on the Reels upload host. |
| Instagram | The platform fetches the file itself: `image_url` / `video_url` on the container. |
| LinkedIn | The adapter reads the whole image from the signed URL into memory and uploads the bytes (HTTP PUT to the `uploadUrl`). App-side cap 20 MB per image for that reason. |
| YouTube | The adapter reads the file from the signed URL in 8 MB ranges and sends them to the resumable upload session. One step sends chunks for at most 45 seconds, then saves its place in `scheduled_posts.platform_state` and continues in the next run. Before each step it asks the session how many bytes it already has. |

**All four adapters require an `https` media URL** (`validatePost` reports `media_url_not_public` otherwise). The local Supabase stack serves Storage over `http://127.0.0.1`, so a post **with media cannot be published against the local stack**: it fails validation before anything is sent. Media publishing is covered only by adapter-level tests that pass an `https` URL and serve the bytes from the mock server (`tests/integration/publisher-mock-platform.test.ts`). It has not been exercised end to end.

Vercel functions accept at most a 4.5 MB request body, so browsers upload **directly to Supabase Storage**, never through a Next.js route.

### 6.4 Connection flow as built

1. `startConnectAction` creates an `oauth_states` row (32 random bytes; only the SHA-256 is stored; bound to user, workspace and platform; 10 minutes) and redirects to the platform's authorisation page.
2. `GET /api/social/[platform]/callback` consumes the state with one atomic UPDATE, re-checks membership and `accounts.connect`, exchanges the code, lists connectable accounts. Details: `API_DOCUMENTATION.md` section 3.2.
3. One account is saved at once. Several (Facebook Pages, YouTube channels) wait, encrypted, on the consumed state row until the person chooses (`completeAccountSelectionAction`).
4. Saving stores the tokens as AES-256-GCM ciphertext in `social_account_credentials`, derives the account's capabilities from the granted scopes, and subscribes webhooks for Facebook and Instagram. A failed subscription does not fail the connection: the account gets a note (`last_error`, `metadata.webhookSubscription = "failed"`) and its comments and messages arrive with the regular sync.

**PKCE is not used on any of the four platforms.** The blueprint planned "PKCE where supported". Reading the official pages on 2026-11-29: Facebook Login documents no PKCE for the server-side flow (only on its OIDC page, marked "in testing"); Business Login for Instagram documents none; LinkedIn has PKCE only on the native-client flow (a different authorise URL, loopback redirects), which a web app cannot use; Google documents `code_challenge` for installed apps, not for the web-server flow with a client secret (UNVERIFIED for web apps, so it is not sent). Protection is the single-use `state` plus the app secret. `PLATFORM_USES_PKCE` in `registry.ts` is `false` for all four; the verifier storage in `oauth/state.ts` exists and is unused.

**`metaUserId`.** A Meta data-deletion request names an app-scoped *user* id, but a Facebook Page row stores only the Page id. On connect the Facebook adapter therefore reads `GET /me?fields=id` and stores it as `social_accounts.metadata.metaUserId` on every Page of that login; the Instagram adapter stores the app-scoped `id` of `/me` the same way (the account's own id is `user_id`). `POST /api/webhooks/meta/data-deletion` matches accounts by `external_account_id` or by `metadata.metaUserId`. Limits: reading the id is best effort (a failure does not stop the connection, and that Page then cannot be matched automatically), and it is UNVERIFIED which of the two ids an Instagram Login app receives in a deletion request, which is why both are matched.

### 6.5 Test switch and mock platform server

- **`SOCIAL_API_BASE_URL_OVERRIDE`** (testing only; `config/env.ts` refuses it when `VERCEL_ENV` is `production`). When set, `socialFetch` sends every platform call to that origin with the real host as the first path segment: `https://graph.facebook.com/v27.0/me` becomes `<override>/graph.facebook.com/v27.0/me`. `startConnectAction` applies the same rewrite to the authorisation URL, so the browser is sent to the mock as well. Media URLs are never rewritten.
- **Mock platform server** (`tests/helpers/mock-platform/server.mjs`, plain `node:http`, fixed address `http://127.0.0.1:4571`). It imitates the OAuth and publishing endpoints of the four platforms. It never calls a real platform and every id, name and token it hands out is fake. `getMockPlatformEnv()` in `env.mjs` gives the environment for the app under test; `global-setup.ts` starts it for a Playwright run; `node tests/helpers/mock-platform/start.mjs` runs it on its own.
- **Scenarios.** For the connect flow a test sets two cookies on the mock's origin: `mock_scenario` (`single`, `multi`, `none`, `cancel`, `exchange_fail`) and `mock_seed` (digits, to keep parallel tests apart). The scenario travels inside the fake code and tokens (`mock-<what>.<scenario>.<seed>.<n>`), so the server keeps no per-flow state. `refresh_revoked` makes a token refresh fail. For publishing the scenario is read from the access token: `publish_validation`, `publish_auth`, `publish_rate_limit`, `publish_server_error`, `publish_timeout` (the post is created, then the connection is dropped), `publish_timeout_lost` (dropped, nothing created), `publish_slow`, `publish_upload` (YouTube really receives the bytes).
- **Control routes:** `/__health`, `/__requests?seed=`, `/__posts?seed=`, `/__reset?seed=`, `/__media?size=`.
- **Not mocked:** comments, messaging, insights and webhook deliveries. Those adapter functions are covered by unit tests with fixture files (`tests/fixtures/<platform>/`). The fixtures were written from the documented response shapes; none was recorded from a real platform. The integration tests for the engagement sync and the analytics sync use a fake adapter, and the webhook integration test signs its own deliveries with the mock app secret.
- **Used by:** the Playwright specs `tests/e2e/accounts.spec.ts` and `tests/e2e/scheduling.spec.ts`, `tests/integration/accounts-refresh.test.ts` (token refresh against the mock Google), `tests/integration/publisher-mock-platform.test.ts` (the real adapters of all four platforms against the publishing scenarios) and `tests/integration/publisher-worker.test.ts` (the publisher with the real Facebook adapter).

## 7. Platform details

Each subsection lists what the adapter needs. "Complexity" is the estimated build effort: Low, Medium, High. For the four built platforms the bullets were corrected to what the adapter does; "As built" notes say where the 2026-11-29 reading of the official pages differs from the 2026-11-28 research.

### 7.1 Instagram — built (`lib/social/instagram/`)

- **Docs:** https://developers.facebook.com/docs/instagram-platform/overview
- **Two login options:**
  - *Instagram Login* (`graph.instagram.com`): no Facebook Page needed. Simplest onboarding.
  - *Facebook Login* (`graph.facebook.com`): requires a linked Page. Adds hashtag search, `story_insights` and mentions webhooks.
  - **Decision:** build Instagram Login first. Add the Facebook Login path only if a needed feature requires it. **As built: only Instagram Login exists.**
- **Eligibility:** Business or Creator accounts only. One login connects exactly one professional account.
- **OAuth (Instagram Login):** authorize `https://www.instagram.com/oauth/authorize` → POST `https://api.instagram.com/oauth/access_token` (short-lived) → GET `https://graph.instagram.com/access_token?grant_type=ig_exchange_token` (60 days) → refresh with `/refresh_access_token?grant_type=ig_refresh_token` (token must be at least 24h old and not expired). No refresh token (the token itself is exchanged), no PKCE, no documented revoke endpoint. It uses its own app id and secret (`INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET`), separate from the Meta app.
- **As built — token and profile responses are wrapped.** The short-lived token response is documented as `{ "data": [ { access_token, user_id, permissions } ] }` with `permissions` as a comma-separated string; `GET /me` is wrapped in `data[]` in some samples too. The adapter accepts both the wrapped and the flat form. The authorisation code can arrive with `#_` appended; it is stripped.
- **Scopes:** `instagram_business_basic`, `instagram_business_content_publish`, `instagram_business_manage_comments`, `instagram_business_manage_messages`, `instagram_business_manage_insights`. All need Advanced Access for accounts you do not own. The old names (`business_basic`, …) were deprecated on 2025-01-27.
- **Publishing:** `POST /{ig-id}/media` (create container) → poll `status_code` once a minute (the adapter gives up after 15 polls) → `POST /{ig-id}/media_publish`. Carousel **2 to 20** items. Containers expire after 24h. The container id is saved before publishing, so a retry never creates a second container.
- **Limits:** the official pages disagree (one says 100 posts / 24h, three say 50). **Never hardcode.** The adapter reads `GET /{ig-id}/content_publishing_limit` before every publish and refuses to start when the quota is used up (retry in an hour, because the window is rolling). Image: **JPEG only**, 8 MB, aspect 4:5 to 1.91:1 for feed images, alt text up to 1,000 characters. Reels: MP4/MOV, 3 s–15 min, 300 MB, aspect 0.01:1 to 10:1. Story video: 3–60 s, 100 MB. Caption: 2,200 characters, 30 hashtags, 20 mentions.
- **Not possible through the API:** text-only posts; clickable links; link or poll stickers on Stories; a caption on a Story; editing a published post; personal accounts.
- **Not built:** video items inside a carousel (UNVERIFIED: the reference as read says Reels cannot be carousel items, and the `media_type=VIDEO` child form was not confirmed); the resumable upload protocol (documented for Facebook Login apps only).
- **Comments:** `GET /{media}/comments` (top-level comments newest first, at most 50 per page, no time filter; replies requested as a nested field), `POST /{comment}/replies`, hide with `POST /{comment}` `hide=true|false`, `DELETE /{comment}`. A reply to a reply attaches to the top-level comment. Hidden comments cannot be replied to.
- **Messaging:** user must write first; 24h window. **Messages are limited to 1,000 bytes of UTF-8** (not characters); the app checks this before sending. Not built: the `human_agent` 7-day extension (its request format could not be confirmed on an official page — UNVERIFIED — and it needs review) and the private reply to a comment. Listing a conversation's messages returns only ids and times; the text needs one call per message and only the 20 most recent have details. The sync reads at most 5 new messages per conversation per run.
- **Insights:** account metrics requested with `metric_type=total_value&period=day`, one request per UTC day: `reach`, `views`, `accounts_engaged`, `total_interactions`, `likes`, `comments`, `saves`, `shares`. Media metrics: `reach`, `views`, `likes`, `comments`, `saved` (note: `saved` here, `saves` at account level), `shares`, `total_interactions`. Stories have their own set (`reach`, `views`, `shares`, `replies`, `total_interactions`). `impressions` is deprecated: it stays empty and `views` is used. The follower count is a current value with no history, so it is written to today's row only. Account metrics are kept 90 days, Story metrics 24h. Data can lag up to 48h. Some metrics need 100+ followers. Range per call capped by the app at 30 days.
- **Webhooks:** fields `comments` and `messages`, subscribed per account with `POST /{ig-id}/subscribed_apps` on connect. Requirements: the app is Live, `comments` needs Advanced Access, the account is public. The payload carries no comment time, so the delivery time is stored. There is no unsubscribe call on disconnect; events of a disconnected account are ignored. `live_comments` and `mentions` are not handled.
- **UNVERIFIED — webhook signing secret.** The page says the signature uses "your app's App Secret" without saying whether that is the Instagram app secret or the Meta app secret. A signature made with either configured secret is accepted.
- **Rate limit:** `4800 × impressions` calls per 24h; header `X-Business-Use-Case-Usage`.
- **Complexity:** High (container flow, review process, messaging rules).

### 7.2 Facebook Pages — built (`lib/social/facebook/`)

- **Docs:** https://developers.facebook.com/docs/pages-api/overview
- **Graph version:** v27.0 (introduced 2026-11-04, no end date published yet). About three releases a year, each supported about two years. The version is one constant (`META_DEFAULT_GRAPH_VERSION` in `meta-shared/graph.ts`), overridable with `META_GRAPH_VERSION`. `META_GRAPH_VERSION_SUNSET` is `null` until Meta announces a date.
- **Eligibility:** Pages only. The Groups API was removed on 2024-04-22. Personal timelines and polls are not in the API. A Page can be connected when the person has at least one of the tasks `CREATE_CONTENT`, `MODERATE`, `MANAGE` on it; other Pages are listed as unavailable with the reason.
- **OAuth:** `https://www.facebook.com/v27.0/dialog/oauth` → code exchange → `fb_exchange_token` for a ~60-day user token → `/me/permissions` for the permissions really granted → `/me/accounts` for Page tokens. Only the **Page** token is stored. Long-lived Page tokens have no expiry date but can be invalidated. There is no refresh token and no revoke (section 6.1): on failure the user reconnects. No PKCE (section 6.4).
- **Permissions:** `pages_show_list`, `pages_manage_posts`, `pages_read_engagement`, `pages_manage_engagement`, `pages_read_user_content`, `pages_manage_metadata` (webhooks), `pages_messaging` (Messenger), `read_insights`. Each needs App Review (Advanced Access).
- **As built — permission name corrected.** The blueprint listed `pages_read_user_engagement`. That is not a real permission; the name is **`pages_read_user_content`**. Reading comments needs it together with `pages_read_engagement`.
- **Publishing:** text/link `POST /{page}/feed`; one photo `POST /{page}/photos` with `url`; several photos are uploaded unpublished and attached to one feed post with `attached_media` (Meta documents no maximum; the app caps it at 10 to stay inside one function run); video `POST https://graph-video.facebook.com/…/{page}/videos` with `file_url`; Reels `POST /{page}/video_reels` start → hand the file URL to the upload host → finish → poll the video status (3–90 s, 9:16, at least 540×960, 30 API posts / 24h). Photos: at most 10 MB; JPEG, PNG, GIF, BMP, TIFF. A post cannot mix photos and videos. With media, no link preview is shown.
- **As built — `/photos` uses `caption`.** The text of a photo post is sent as `caption`; `message` is deprecated on that edge.
- **UNVERIFIED:** `file_url` on the `graph-video.facebook.com` host (each is documented, but no official sample shows both together); the 63,206-character text limit (the commonly quoted number; the `/feed` reference states no limit, so it is used as the validation ceiling); the 2,000-character Messenger text limit (the Send API reference could not be opened).
- **Comments:** `GET /{post}/comments` with `filter=stream` (replies come in the same flat list), reply with `POST /{comment}/comments`, hide with `is_hidden=true|false`, delete. UNVERIFIED: `message`, `from`, `created_time` and `is_hidden` are requested explicitly but were not all listed as read fields on the comment reference as fetched, so the parser treats them as optional and skips a comment without a usable date.
- **Messaging (Messenger):** 24h window, sent with `messaging_type: RESPONSE`. Not built: the `HUMAN_AGENT` 7-day tag (UNVERIFIED request format; needs App Review). Same message-listing limits as Instagram (section 7.1).
- **Insights:** `GET /{page}/insights`, at most 90 days per call. `page_impressions*`, `post_impressions*`, `page_fans*` and `page_engaged_users` are deprecated and are not requested. The adapter requests `page_media_view`, `page_total_media_view_unique`, `page_follows`, `page_post_engagements` for the Page and `post_media_view`, `post_total_media_view_unique`, `post_clicks`, `post_reactions_by_type_total` per post. Consequence: **there is no impressions number for Facebook**; `views` and `reach` come from the media-view metrics. Insights exist only for Pages with 100 or more likes. UNVERIFIED: a daily value's `end_time` is treated as the end of the day it covers (the row is dated the day before); confirm against a staging account.
- **Rate limit:** `4800 × engaged users` per 24h for Pages; headers `X-App-Usage`, `X-Business-Use-Case-Usage`. The wait time is taken from `estimated_time_to_regain_access`.
- **Webhooks:** subscribe with `POST /{page}/subscribed_apps` on connect, fields `feed`, `messages`, `message_echoes`; `DELETE /{page}/subscribed_apps` on disconnect. Only `feed` items of type `comment` and messaging events with a message are handled.
- **Complexity:** Medium.

### 7.3 Meta webhooks and compliance (shared) — built (`lib/social/meta-shared/`)

- **Verification handshake:** GET with `hub.mode=subscribe`, `hub.verify_token`, `hub.challenge` → compare the token with `META_WEBHOOK_VERIFY_TOKEN` in constant time and echo the challenge. One verify token serves Facebook and Instagram.
- **Signature:** header `X-Hub-Signature-256: sha256=<hex>`. HMAC-SHA256 of the **raw request body** exactly as received (never re-serialised JSON) with the App Secret, compared in constant time. (The doc page states "payload and App Secret"; HMAC over the raw body is the standard implementation.)
- Reply `200` quickly. Meta retries for up to 36 hours and may batch up to 1,000 updates. Events can repeat: every event carries a dedupe key and `webhook_events` has a unique key on it.
- **Data deletion — built:** `POST /api/webhooks/meta/data-deletion` verifies `signed_request` (`<base64url signature>.<base64url payload>`, HMAC-SHA256 over the encoded payload) with the Meta app secret or the Instagram app secret, deletes the stored credentials and the fetched data (comments, conversations with their messages, analytics snapshots, stored webhook payloads) of every account connected with that login, marks the accounts `disconnected`, cancels their pending jobs, and returns `{ url, confirmation_code }`. Matching uses `metaUserId` (section 6.4). The public page `/data-deletion` only shows the code back.
- **Deauthorize callback:** not built; payload format UNVERIFIED.

### 7.4 Threads — not built

- **Docs:** https://developers.facebook.com/docs/threads/overview
- **OAuth:** `https://threads.com/oauth/authorize` → POST `https://graph.threads.com/oauth/access_token` → `th_exchange_token` (60 days) → `th_refresh_token`.
- **Scopes:** `threads_basic`, `threads_content_publish`, `threads_read_replies`, `threads_manage_replies`, `threads_manage_insights`, `threads_delete`, `threads_manage_mentions`.
- **Publishing:** `POST /{user}/threads` → wait about 30 s → `POST /{user}/threads_publish`. Text 500 characters and up to 5 links; image JPEG/PNG 8 MB; video up to 300 s, 1 GB; carousel 2–20 items; polls on text-only posts.
- **Limits (rolling 24h):** 250 posts, 1,000 replies, 100 deletes. Check `GET /{user}/threads_publishing_limit`.
- **Replies:** read, reply, hide (`manage_reply?hide=true`). Webhooks `replies`, `mentions`, `publish`, `delete` need a verified business.
- **Messaging:** none.
- **Insights:** media `views`, `likes`, `replies`, `reposts`, `quotes`, `shares`; user `views`, `followers_count`, and more.
- **Complexity:** Medium.

### 7.5 WhatsApp Business (Cloud API) — not built

- **Docs:** https://developers.facebook.com/docs/whatsapp/cloud-api/overview
- **Role in SocialFlow:** unified inbox channel only. It is **not** shown in the composer. There is no official API for feed posts, Channels or Status.
- **Auth:** Embedded Signup (code → Business Integration System User token) for customers; System User token for the developer's own number.
- **Permissions:** `whatsapp_business_messaging`, `whatsapp_business_management`. App Review and Advanced Access are required to serve customers.
- **Rules:** users must opt in. Free-form replies only inside the 24h customer service window. Outside it, only approved templates, which cost money.
- **Pricing:** per message (since 2025-07-01). Service messages and in-window utility templates are charged again since 2026-10-01, with 1,000 free service messages per number per month.
- **Limits:** tiers of 250 / 2,000 / 10,000 / 100,000 / unlimited unique users per 24h for business-initiated messages; 80 messages/s default throughput; one message per 6 s to the same user.
- **Complexity:** High (onboarding, templates, cost metering). Tier 3.

### 7.6 LinkedIn — member profile built; Company Pages not connectable (`lib/social/linkedin/`)

- **Docs:** https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api
- **What exists:** connecting a **member profile** with the self-serve products ("Share on LinkedIn" + "Sign In with LinkedIn using OpenID Connect") and posting to it. **Connecting a Company Page is not built**: listing a person's organisations needs the Community Management API (`rw_organization_admin`, a separate vetted app) and the organisation lookup endpoint was not verified. The code for comments, Page statistics and webhooks is written and unit-tested, but every one of those functions refuses a member account, so nothing reaches them in the running app. The variables `LINKEDIN_PAGES_CLIENT_ID` / `LINKEDIN_PAGES_CLIENT_SECRET` exist in `config/env.ts`; only the secret is read (webhook signature).
- **OAuth:** authorize `https://www.linkedin.com/oauth/v2/authorization`, token `https://www.linkedin.com/oauth/v2/accessToken`. Scopes requested: `openid`, `profile`, `w_member_social` (`email` is not requested). The member id comes from `GET /v2/userinfo` and is stored as `urn:li:person:{sub}` (no page spells that URN out literally; verified by implication only). Access token 60 days. Refresh tokens (365 days, fixed) only for approved Marketing Developer Platform partners; otherwise the member re-authorises. Requesting a different scope set invalidates the member's earlier tokens for this app.
- **As built — no PKCE.** PKCE exists only on LinkedIn's native-client flow (a different authorise URL, loopback redirects, enabled by LinkedIn per app), which a web app cannot use. The earlier "PKCE: UNVERIFIED" is resolved: not used.
- **As built — no revoke.** LinkedIn documents token introspection but no revoke endpoint. Disconnecting deletes the stored token; the grant stays at LinkedIn until it expires or the member removes it there.
- **Versioning:** headers `Linkedin-Version: YYYYMM` (on `/rest/` paths) and `X-Restli-Protocol-Version: 2.0.0`. Monthly releases, each supported at least 12 months. Default `202611`, overridable with `LINKEDIN_API_VERSION`. A missing version answers 400 `VERSION_MISSING`, a sunset one 426 `NONEXISTENT_VERSION`; both are mapped to `validation` (retrying cannot help). The end of support for `202611` is an estimate (`2027-11-15`; LinkedIn had published none yet) and a unit test fails 60 days before it.
- **Publishing:** `POST https://api.linkedin.com/rest/posts`. Built: text, one image, multi-image (2–20), article link. Success is `201` with the post URN in the `x-restli-id` header. Text is sent in the "little" format, so the reserved characters `| { } @ [ ] ( ) < > # \ * _ ~` are escaped (a `#` that starts a hashtag is kept). An article post needs its title from the app (LinkedIn does not read link previews through the API), so validation refuses a link post without one. Only `lifecycleState: PUBLISHED` is accepted at creation. Not built: video, documents, polls. No organic carousel.
- **UNVERIFIED — must be tested on a real self-serve app before launch.** The Posts API permission table lists `w_member_social`, but the self-serve "Share on LinkedIn" product page still documents only the legacy **`/v2/ugcPosts`** and `/v2/assets` endpoints. The adapter uses **`/rest/posts`** and `/rest/images`. If a self-serve token is refused there, `lib/social/linkedin/publish.ts` must switch to the UGC endpoints.
- **Images:** `POST /rest/images?action=initializeUpload` → HTTP PUT of the bytes to `uploadUrl` (host checked against `linkedin.com` / `licdn.com`) → use the `urn:li:image:…`. A token with only `w_member_social` cannot `GET /rest/images`, so the image status is not polled; the post is created right after the upload. Images: JPEG, PNG, GIF; fewer than 36,152,320 pixels; alt text up to 4,086 characters; app-side cap 20 MB.
- **UNVERIFIED:** the 3,000-character text limit (LinkedIn's well-known number; neither the Posts API page nor its schema states one); the post URL form `https://www.linkedin.com/feed/update/{urn}/` for `urn:li:share` (documented for `urn:li:ugcPost`).
- **As built — a member's own posts cannot be listed** (`r_member_social` is closed). So there is no `findRecentPost` for LinkedIn: a publish request with an unknown outcome always goes to a person to check.
- **Scopes for Pages (not requested today):** `w_organization_social`, `r_organization_social`, `rw_organization_admin` (Community Management API). The Comments page uses `_feed` scope names (`w_organization_social_feed`, `r_organization_social_feed`): confirm which names the app is granted. The capability rules accept `r_organization_social_feed` or `r_organization_social` for reading.
- **Comments (Company Pages only, unreachable today):** `/rest/socialActions/{urn}/comments` — list, reply, delete. There is no hide-comment endpoint. UNVERIFIED details: the exact `object` value expected when replying; and deleting uses the thread URN inside the comment URN, while the docs show the post URN in the path. The Comments API returns only the author's URN, so no author name is stored.
- **Analytics:** Page `organizationalEntityShareStatistics` (rolling 12 months; follower totals are not returned). Member `memberCreatorPostAnalytics` with `r_member_postAnalytics`, one request per metric and post. A member profile connected with the self-serve scopes has no statistics at all.
- **Webhooks (Company Pages only, unreachable today):** organisation social action notifications. Only for apps with an approved webhook use case (Standard tier; push is disabled in the Development tier). Only comment actions are parsed.
- **As built — webhook signature format (differs from Meta).** The header `X-LI-Signature` holds the bare lower-case hex of HMAC-SHA256 over the string `"hmacsha256=" + <raw body>`, keyed with the client secret. Endpoint validation is `GET ?challengeCode=…`, answered within 3 seconds with `{ challengeCode, challengeResponse }` where the response is the HMAC-SHA256 hex of the code. Because the same secret signs both, the app signs a challenge only when it matches `^[A-Za-z0-9_-]{1,128}$`; otherwise anyone could obtain a valid delivery signature by sending `challengeCode=hmacsha256=<body>`.
- **Messaging:** none. The Messages API is restricted to approved partners and forbids automated sends.
- **Limits:** Share on LinkedIn: 150 requests per member per day (UTC), 100,000 per app. LinkedIn documents no `Retry-After`; it is used when present.
- **Complexity:** Medium for member posting; High for Pages (approval process).

### 7.7 YouTube — built (`lib/social/youtube/`)

- **Docs:** https://developers.google.com/youtube/v3 · https://developers.google.com/youtube/analytics
- **OAuth:** `https://accounts.google.com/o/oauth2/v2/auth` with `access_type=offline`, `prompt=consent` (so every connect returns a refresh token; Google sends it only on the first authorisation otherwise) and `include_granted_scopes=true` → `https://oauth2.googleapis.com/token`. A connect without a refresh token is refused. Access token about 1 hour, refreshed on demand; the refresh token does not rotate. It dies when unused for six months, after 7 days if the consent screen is in "Testing", when the person revokes access, or when more than 100 exist for the account. Revoke: `POST https://oauth2.googleapis.com/revoke` (the only one of the four platforms with a revoke call). No PKCE (section 6.4).
- **Scopes:** `youtube.upload`, `youtube.force-ssl` (comments), `youtube.readonly`, `yt-analytics.readonly`. People can untick individual scopes at Google: the granted set is stored and drives the account's capabilities.
- **Publishing:** resumable upload to `https://www.googleapis.com/upload/youtube/v3/videos` (section 6.3). A post is exactly one video. Title required, at most 100 characters; description at most 5,000 **bytes**; neither may contain `<` or `>`; tags at most 500 characters in total (commas count, a tag with a space counts 2 more); file at most 256 GB (the 12-hour length limit could not be confirmed and is not enforced). Options: `privacyStatus`, `categoryId`, `tags`, `madeForKids`, `notifySubscribers`. Shorts have no separate endpoint or flag in the API; the app does not promise "publish as Short". Community posts: pilot partners only → not supported. Native `publishAt` is not used.
- **As built — quota costs.** `videos.insert` has its own bucket of 100 calls per day and costs 1 unit per call; `search.list` likewise has its own bucket; everything else shares 10,000 units per day. Writes to comments (reply, moderation) cost 50 units each, list calls 1 unit. Daily quotas reset at midnight Pacific Time.
- **As built — quota handling.** The app keeps **no** per-day quota counter and does not refuse work ahead of time (the blueprint planned one). It reacts to the platform's answer: a quota error stops that job until the next midnight Pacific Time, and the analytics sync leaves a platform alone for the rest of a run after a quota answer. The same holds for the other documented daily limits: Facebook's 30 Reels per day and LinkedIn's 150 requests per member per day are recorded as constants but not counted by the app; only Instagram's publishing limit is read from the platform before publishing.
- **As built — error reasons mapped.** `quotaExceeded`, `dailyLimitExceeded`, `uploadLimitExceeded` → `quota` (`uploadLimitExceeded` is the channel's own upload limit; its window is not documented, so it is treated like the daily quota). `rateLimitExceeded`, `userRateLimitExceeded` → `rate_limit`. `authError`, `expired`, `authorizationRequired`, `youtubeSignupRequired`, `insufficientPermissions`, and `invalid_grant` on the token endpoint → `auth`. `backendError` → `platform`. An upload session that answers 404 has expired: the upload starts again.
- **Private lock:** since 2026-11-02 unverified projects are no longer forced to private uploads. The compliance audit is now only for extra quota. (From the 2026-11-28 research; not re-read on 2026-11-29.)
- **Comments:** `commentThreads.list` (one video, or every thread on the channel's videos; newest first), reply with `comments.insert` (replies attach to the top-level comment), moderation with `comments.setModerationStatus`: hide = `heldForReview`, unhide = `published`, delete = `rejected`. `comments.delete` exists, but the docs do not say that a channel owner may delete other people's comments with it (UNVERIFIED); rejecting is the documented moderation path. So "Delete" on a YouTube comment rejects it.
- **Analytics:** channel per day from `GET https://youtubeanalytics.googleapis.com/v2/reports?ids=channel==MINE` with `views`, `likes`, `comments`, `shares`, `estimatedMinutesWatched`, `averageViewDuration`, `subscribersGained`, `subscribersLost`. Per video, lifetime totals from `videos.list?part=statistics` (up to 50 ids per call): views, likes, comments.
- **As built — no thumbnail-impression or click-through-rate metric.** These APIs do not provide thumbnail impressions, CTR, reach or saves. Those columns stay empty for YouTube, and the follower count has no daily value (only gains and losses, kept in the raw data). The product must not show them as zero.
- **Push:** PubSubHubbub for uploads and title/description changes only. Comments are polled. The YouTube page names the hub and the topic URL but does not describe the challenge echo, `hub.secret` or the `X-Hub-Signature` header; those follow the PubSubHubbub 0.4 specification (UNVERIFIED against a Google page): HMAC-SHA1 of the body, keyed with the `hub.secret`. **`YOUTUBE_PUSH_SECRET`** is optional (at least 32 characters); when it is unset the secret is derived from the Google client secret with a one-way HMAC. **Not built: the subscription call to the hub.** The endpoint can answer a challenge (only for a connected channel) and verify and parse a notification, but no code subscribes a channel, and a parsed notification changes no data. Treat push as not working.
- **UNVERIFIED:** field names inside `snippet` / `statistics` of `channels.list` were not re-read, so everything except `id` is parsed as optional. The watch URL `https://www.youtube.com/watch?v={id}` is YouTube's public form, not stated on the API pages read.
- **Complexity:** High (large resumable uploads inside serverless time limits, quota control).

### 7.8 X — not built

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

### 7.9 Pinterest — not built

- **Docs:** https://developers.pinterest.com/docs/getting-started/set-up-authentication-and-authorization/
- **OAuth:** authorize `https://www.pinterest.com/oauth/`, token `https://api.pinterest.com/v5/oauth/token`. Access token 30 days; refresh token 60 days and **rotated on every refresh** (always store the new one).
- **Scopes:** `boards:read`, `boards:write`, `pins:read`, `pins:write`, `user_accounts:read`.
- **Eligibility:** apps registered on or after 2026-09-14 may get `403 PINNER_DATA_ACCESS_DENIED` for non-business users → require a Pinterest business account.
- **Publishing:** `POST /v5/pins` (a board is required), boards create. Video: `POST /v5/media` → upload → poll → create pin with `video_id` and a cover image. Multi-image pins: UNVERIFIED.
- **Access:** Trial = sandbox (pins visible only to the creator). Standard = 100 requests/second per user after review.
- **Analytics:** `/pins/{id}/analytics`, `/user_account/analytics` — `IMPRESSION`, `SAVE`, `PIN_CLICK`, `OUTBOUND_CLICK`. Required scopes: UNVERIFIED.
- **Comments, messaging, webhooks:** none found.
- **Complexity:** Low to Medium.

### 7.10 Telegram — not built

- **Docs:** https://core.telegram.org/bots/api
- **Connection (no OAuth):** the user creates a bot with BotFather, pastes the bot token in SocialFlow, and adds the bot as an admin (with `can_post_messages`) to the channel or group. SocialFlow validates with `getMe` and `getChat`, encrypts the token, and sets a webhook.
- **Publishing:** `sendMessage` (up to 4,096 characters), `sendPhoto` (10 MB), `sendVideo` (50 MB), `sendMediaGroup` (2–10 items); captions up to 1,024 characters. By URL: 5 MB photos, 20 MB other files.
- **Limits:** about 1 message/second per chat, 20 messages/minute per group, about 30 messages/second overall.
- **Webhooks:** `setWebhook` with `secret_token`; Telegram sends it back in `X-Telegram-Bot-Api-Secret-Token`. Each connected bot gets its own random secret.
- **Comments / inbox:** only what the bot receives as updates (private chats with the bot, linked discussion groups).
- **Analytics:** none.
- **Complexity:** Low.

### 7.11 Reddit — not built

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

The first four rows are built (`TOKEN_POLICIES` in `lib/social/oauth/tokens.ts`, `runRefreshTokens` in `features/accounts/worker.ts`). The others are the plan for platforms that are not built.

| Platform | Access token | Refresh | What the app does |
|---|---|---|---|
| Instagram | 60 days | Refresh endpoint (token ≥ 24h old) | Refresh when fewer than 10 days remain (and the token is at least 24 hours old) |
| Facebook | Page token: no fixed expiry | None | **Weekly validity check**, see below |
| LinkedIn | 60 days | Partners only | With a stored refresh token: refresh when fewer than 7 days remain. Without one (every self-serve connection): the account becomes `expiring_soon` with a warning at 14 days and again at 3 days, then `needs_reauth` when the token has expired; the member reconnects. |
| YouTube | ~1 hour | Refresh token (does not rotate) | Refresh on demand, when fewer than 5 minutes remain, before a call |
| Threads (not built) | 60 days | Refresh endpoint | Refresh when fewer than 10 days remain |
| X (not built) | 2 hours | Refresh token | Refresh on demand before each call |
| Pinterest (not built) | 30 days | 60-day rotating refresh token | Refresh when fewer than 7 days remain; store the rotated token |
| Reddit (not built) | 1 hour | Permanent refresh token | Refresh on demand |
| Telegram (not built) | Bot token, no expiry | — | Validate weekly with `getMe` |
| WhatsApp (not built) | System User token, long-lived | — | Validate weekly |

**How a refresh runs.** Every caller that needs an adapter goes through `getAdapterContext`, which refreshes first when the token is due. The hourly `refresh-tokens` job does the same for every credential that expires within 14 days. A refresh takes a per-account lock (`social_account_credentials.refresh_locked_until`, one atomic UPDATE, 60 seconds; a lock whose time has passed belongs to a dead worker and is taken over) and reads the tokens from the row that UPDATE returned, so two function instances never refresh the same token at the same time and a rotating refresh token is never used twice. A token closer than 60 seconds to its expiry is not handed to an adapter. When the platform refuses the refresh (`auth`), the account becomes `needs_reauth` and the owners and admins get one notification per stored token (in-app and email).

**Weekly validity check for non-expiring Facebook Page tokens.** A Page token has no expiry date, so nothing would notice a revoked one until it is needed. After the refresh pass, the `refresh-tokens` job test-calls each active Facebook Page with one cheap read (`GET /{page-id}?fields=id` with the Page token, no extra permission), at most once every 7 days per account. The time of the last good check is kept in `social_accounts.metadata.tokenCheckedAt`; a new connection counts as checked. An `auth` answer marks the account `needs_reauth` and notifies like a refused refresh. Any other failure (network, rate limit, platform trouble) says nothing about the token: nothing changes and the check is tried again on a later run. Only Facebook has such a check today.

**Disconnect.** The platform is asked to revoke where an endpoint exists (YouTube only), Facebook Page webhooks are unsubscribed, the credentials row is deleted whatever the platform answered, the account is marked `disconnected` (the row stays, because published posts and statistics point at it) and its waiting jobs are cancelled.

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

Additional pages cited in the adapter code (read on 2026-11-29):

| Topic | URL |
|---|---|
| Facebook Login manual flow | https://developers.facebook.com/docs/facebook-login/guides/advanced/manual-flow |
| Meta permissions reference | https://developers.facebook.com/docs/permissions |
| Graph API comments | https://developers.facebook.com/docs/graph-api/reference/object/comments/ |
| Page insights reference | https://developers.facebook.com/docs/graph-api/reference/page/insights/ |
| Page webhooks reference | https://developers.facebook.com/docs/graph-api/webhooks/reference/page/ |
| Messenger conversations | https://developers.facebook.com/docs/messenger-platform/conversations |
| Business Login for Instagram | https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/business-login |
| Instagram conversations API | https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/conversations-api |
| Instagram media comments | https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-media/comments |
| Instagram media insights | https://developers.facebook.com/docs/instagram-platform/reference/instagram-media/insights |
| Instagram webhooks | https://developers.facebook.com/docs/instagram-platform/webhooks |
| LinkedIn authorization code flow | https://learn.microsoft.com/en-us/linkedin/shared/authentication/authorization-code-flow |
| LinkedIn Images API | https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/images-api |
| LinkedIn Comments API | https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/comments-api |
| LinkedIn share statistics | https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/share-statistics |
| LinkedIn member post statistics | https://learn.microsoft.com/en-us/linkedin/marketing/community-management/members/post-statistics |
| LinkedIn webhook validation | https://learn.microsoft.com/en-us/linkedin/shared/api-guide/webhook-validation |
| LinkedIn organisation social action notifications | https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/organization-social-action-notifications |
| Google OAuth for web server apps | https://developers.google.com/identity/protocols/oauth2/web-server |
| YouTube resumable upload | https://developers.google.com/youtube/v3/guides/using_resumable_upload_protocol |
| YouTube commentThreads.list | https://developers.google.com/youtube/v3/docs/commentThreads/list |
| YouTube comments.setModerationStatus | https://developers.google.com/youtube/v3/docs/comments/setModerationStatus |
| YouTube push notifications | https://developers.google.com/youtube/v3/guides/push_notifications |

## 10. To confirm on a real platform app before launch

Nothing below can be settled from the code or the mock server. Each item needs a real app and a test account. The file named is where the assumption lives.

| # | Platform | What to confirm | Where |
|---|---|---|---|
| 1 | LinkedIn | A self-serve `w_member_social` token is accepted on `/rest/posts` and `/rest/images`. If not, switch to `/v2/ugcPosts` + `/v2/assets`. | `lib/social/linkedin/publish.ts` |
| 2 | LinkedIn | The member URN is `urn:li:person:{sub}` from `/v2/userinfo`. | `lib/social/linkedin/mappers.ts` |
| 3 | LinkedIn | 3,000-character limit; post URL form for `urn:li:share`. | `lib/social/linkedin/constants.ts` |
| 4 | LinkedIn (Pages) | Reply `object` value; delete path with the thread URN; granted scope names (`_feed` or not). | `lib/social/linkedin/comments.ts` |
| 5 | Facebook | `file_url` works on the `graph-video.facebook.com` host. | `lib/social/facebook/constants.ts` |
| 6 | Facebook | Text limit (63,206) and Messenger text limit (2,000). | `lib/social/facebook/constants.ts` |
| 7 | Facebook | Comment read fields (`message`, `from`, `created_time`, `is_hidden`) are returned. | `lib/social/facebook/mappers.ts` |
| 8 | Facebook | A daily insight's `end_time` is the end of the day it covers. | `lib/social/facebook/mappers.ts` |
| 9 | Instagram | Which secret signs webhooks (Instagram app secret or Meta app secret). | `lib/social/instagram/webhooks.ts` |
| 10 | Instagram | Which id a data-deletion request carries for an Instagram Login app. | `lib/social/instagram/mappers.ts` |
| 11 | Instagram | Whether video items are allowed inside a carousel. | `lib/social/instagram/publish.ts` |
| 12 | Meta | Media-processing error subcodes (2207003, 2207020, 2207026, 2207027, 2207052); they only refine `validation` into `media`. | `lib/social/meta-shared/graph.ts` |
| 13 | Meta | Request format of the human-agent tag (7-day reply window). Not built until confirmed. | `lib/social/meta-shared/messaging.ts` |
| 14 | YouTube | Whether a channel owner may use `comments.delete` on other people's comments. | `lib/social/youtube/comments.ts` |
| 15 | YouTube | Push hub behaviour (`hub.secret`, `X-Hub-Signature`); and the subscription call still has to be built. | `lib/social/youtube/webhooks.ts` |
| 16 | YouTube | Field names of `channels.list` `snippet` / `statistics`. | `lib/social/youtube/mappers.ts` |
| 17 | Google | PKCE for the web-server flow (not sent today). | `lib/social/youtube/oauth.ts` |
| 18 | All four | A post **with media**, end to end: the signed Storage URL must be reachable by the platform (Facebook, Instagram) and readable by the adapter (LinkedIn, YouTube). Never exercised against the local stack (section 6.3). | `features/scheduler/publish-input.ts` |
