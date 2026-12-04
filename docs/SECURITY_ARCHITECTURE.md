# SocialFlow AI — Security and Performance Architecture

> Part of the SocialFlow AI blueprint. Read `PROJECT_CREATION_BLUEPRINT.md` first.
> Research date: 2026-11-28. Brought in line with the built code on 2026-11-30.

**Status.** The application is built and runs against the local Supabase stack. Nothing is deployed. This document now states what the code does. Controls that the design names but the code does not implement are listed here once and marked "not built" in their sections:

| Control | State |
|---|---|
| Content Security Policy | **Built without a nonce**: inline scripts are allowed (section 9) |
| CAPTCHA on auth forms | **Not built.** The auth actions pass an optional `captchaToken` through to Supabase Auth, but no form renders a CAPTCHA widget and none is configured in `supabase/config.jsonc` (section 3) |
| MFA (TOTP) | **Not built.** No enrolment or challenge screen, no `aal` enforcement; TOTP is switched off in `supabase/config.jsonc` (section 3) |
| Vercel WAF rate-limit rules | **Not configured.** They are settings of a hosted project and nothing is deployed (section 10) |
| Account deletion | **Not built** (section 3) |
| Key rotation job | **Not built.** The per-row re-encrypt function exists; nothing calls it for all rows (section 6) |
| Hard delete of a workspace 30 days after its soft delete | **Not built** (`DATABASE_SCHEMA.md` section 10) |
| Secret scanning, pre-commit key check, `npm audit` in CI, bundle-size check | **Not set up** in this repository (`.github/workflows/ci.yml` runs lint, typecheck, unit tests, build, migrations, pgTAP and the generated-types check) |

## 1. What we protect and from whom

| Asset | Why it matters |
|---|---|
| Social account tokens | A stolen token lets an attacker post as the customer's brand |
| Workspace content (drafts, inbox, analytics) | Private business data; must never cross tenants |
| User accounts and sessions | Entry point to everything above |
| Server secrets (Supabase secret key, encryption keys, AI key, app secrets) | Full control of data or cost |
| Publishing ability | Unwanted public posts damage reputation and cannot be fully undone |

| Threat | Main defences |
|---|---|
| A user of workspace A reads or changes workspace B (IDOR, broken access control) | RLS on every table, DAL checks, explicit `workspace_id` filters, tests per table |
| Account takeover | Supabase Auth and its rate limits, 10-character minimum password, generic answers. Planned and not built: CAPTCHA, MFA for admins. Leaked-password protection is a hosted-project setting and is not enabled anywhere yet |
| Token theft from database, logs or browser | App-layer encryption, server-only modules, log redaction |
| Forged requests to callbacks, webhooks, cron | OAuth `state` (PKCE is not used, section 5), signature checks, shared-secret check |
| Injection (XSS, SQL, prompt injection) | React escaping, parameterised queries, AI output treated as untrusted text. A static CSP blocks foreign scripts, eval, framing and foreign connections (it allows inline scripts, section 9) |
| Abuse and cost attacks (AI spam, API floods) | Rate limits, plan credits, per-workspace spend caps |
| Mistakes by our own automation | Human approval, caps, idempotent jobs, audit log |

## 2. Trust boundaries

1. **Browser** — untrusted. Holds only the session cookies and the Supabase publishable key.
2. **Next.js server on Vercel** — trusted code. Holds secrets in environment variables.
3. **Supabase** — enforces RLS for user sessions; accepts the secret key only from the server.
4. **Third parties** (social platforms, AI provider) — everything received from them is untrusted input.

Rule from the Next.js docs that shapes this design: **every Server Action and every Route Handler is a public HTTP endpoint.** Anyone can call it with any arguments. Each one authenticates, authorises and validates by itself.

## 3. Authentication security

| Control | Implementation |
|---|---|
| Session storage | Supabase session in cookies managed by `@supabase/ssr` (`getAll` / `setAll`). The cookie options are the ones `@supabase/ssr` supplies; the app does not override them. |
| Session verification | `supabase.auth.getClaims()` on the server (`lib/dal/session.ts`, `lib/supabase/proxy.ts`). The Supabase `getSession()` is never trusted in server code. (The DAL exports its own `getSession()` helper; it is a wrapper around `getClaims()`.) |
| Session refresh | `proxy.ts` (repository root) → `updateSession()` in `lib/supabase/proxy.ts` on each matched request. The matcher excludes static files, `/api/webhooks`, `/api/cron` and `/api/health`. |
| Password policy | Minimum 10 characters, checked by Zod (`PASSWORD_MIN_LENGTH` in `config/limits.ts`) and by Supabase Auth (`minimum_password_length` in `supabase/config.jsonc`). Leaked-password protection is a setting of the hosted project; it is not enabled anywhere yet (nothing is deployed). The actions already handle the `weak_password` answer. |
| Email verification | Required before a workspace can be created: `create_workspace()` refuses a user whose email is not confirmed, and the local stack has `enable_confirmations` on. `token_hash` flow through `/auth/confirm`. |
| Enumeration | Sign-up always ends on the "check your inbox" screen; password reset and resend always answer the same; every sign-in refusal has one message. |
| Brute force | Supabase Auth limits only. Hosted default: sign-in and sign-up 30 per 5 minutes per IP. **The local stack raises this to 1,000** (`auth.rate_limit.sign_in_sign_ups` in `supabase/config.jsonc`) so the end-to-end suite is not throttled; that value must not be copied to a hosted project. Not built: CAPTCHA on the forms, a Vercel WAF rule on `/login` and `/register`. The app has no rate limit of its own on the auth actions. |
| Redirects | `next` parameters must pass `isSafeRedirectPath()` in `lib/security/safe-redirect.ts`: one leading `/`, not `//` or `/\`, no backslash or control character anywhere, at most 2,048 characters, and a URL parser must agree it stays on the same origin. The Supabase redirect allow-list for a hosted project is not set yet; the local stack allows `http://localhost:3000/**` and `http://127.0.0.1:3000/**`. |
| MFA | **Not built.** The verified session carries the `aal` claim (`SessionUser.aal`), but nothing reads it, and there is no enrolment or challenge screen. |
| Password change | Reset link (`updatePasswordAction`) and Settings (`changePasswordAction`) both end every other session of the account (`signOut({ scope: "others" })`). The Settings action writes the audit entry `auth.password_changed`. The Settings form asks for the new password twice; it does not ask for the current password, and the local stack has `secure_password_change` off. |
| Sign-out | Server Action `signOutAction`; clears cookies. A form field `scope=global` ends the sessions on every device. |
| Account deletion | **Not built.** There is no action or screen that deletes a user account. |

## 4. Authorization

### 4.1 Role and permission matrix

| Permission | owner | admin | editor | contributor | viewer |
|---|:-:|:-:|:-:|:-:|:-:|
| `workspace.read` | ✅ | ✅ | ✅ | ✅ | ✅ |
| `workspace.update` | ✅ | ✅ | | | |
| `workspace.delete`, `workspace.transfer_ownership` | ✅ | | | | |
| `billing.manage` | ✅ | | | | |
| `team.invite`, `team.remove`, `team.change_role` | ✅ | ✅ (not the owner's role) | | | |
| `accounts.connect`, `accounts.disconnect` | ✅ | ✅ | | | |
| `accounts.read` | ✅ | ✅ | ✅ | ✅ | ✅ |
| `media.upload` | ✅ | ✅ | ✅ | ✅ | |
| `media.delete_own` | ✅ | ✅ | ✅ | ✅ | |
| `media.delete_any` | ✅ | ✅ | ✅ | | |
| `posts.create`, `posts.edit_own` | ✅ | ✅ | ✅ | ✅ | |
| `posts.edit_any`, `posts.delete_any` | ✅ | ✅ | ✅ | | |
| `posts.submit_for_approval` | ✅ | ✅ | ✅ | ✅ | |
| `posts.schedule`, `posts.publish` | ✅ | ✅ | ✅ | | |
| `posts.approve` | ✅ | ✅ | ✅ | | |
| `engagement.read` (comments, inbox) | ✅ | ✅ | ✅ | ✅ | ✅ |
| `engagement.reply`, `engagement.hide`, `engagement.assign` | ✅ | ✅ | ✅ | | |
| `engagement.approve_ai_reply` | ✅ | ✅ | ✅ | | |
| `ai.use` | ✅ | ✅ | ✅ | ✅ | |
| `automations.manage` | ✅ | ✅ | | | |
| `automations.enable_auto_send` | ✅ | ✅ | | | |
| `analytics.read`, `predictions.read` | ✅ | ✅ | ✅ | ✅ | ✅ |
| `analytics.export` | ✅ | ✅ | ✅ | | |
| `audit.read` | ✅ | ✅ | | | |

These are the 34 permission ids in the code. The matrix lives in one file, `lib/dal/permissions.ts`, as a typed map (`PERMISSION_MATRIX`). The file is pure and client-safe; the same map is used by the server checks and by `PermissionGate` in the UI.

How the nuances of the original table are expressed in the code:

- "Contributors delete their own media" → two ids, `media.delete_own` and `media.delete_any`; use `canDeleteMedia(role, { isOwn })`.
- "Contributors submit for approval" → contributors do not hold `posts.schedule` or `posts.publish`; they hold `posts.submit_for_approval`. `mustSubmitForApproval(role)` is true for a role that can write posts but cannot schedule them.
- "Edit / delete own post" → `canEditPost(role, { isOwn })`, `canDeletePost(role, { isOwn })`. There is no `posts.delete_own` id: a contributor's right to delete the own post comes from `posts.edit_own` (and RLS limits it to drafts).
- "Not the owner's role" → `canChangeMemberRole`, `canRemoveMember`, `canInviteWithRole`, `assignableRoles`. Nobody is made owner through a role change; ownership moves only through "transfer ownership" (`workspace.transfer_ownership`, owner only).
- "Hide", "assign" and "transfer ownership", which the original table listed without an id, have their own ids.

`billing.manage` is defined, but there is no billing feature that checks it yet.

Server entry points in `lib/dal/workspace.ts`: `authorizeAction(slug, permission)` for Server Actions (returns `UNAUTHENTICATED`, `NOT_FOUND` or `FORBIDDEN` as an `ActionResult`), `requireWorkspace` / `requireWorkspacePermission` for pages (not-found page when the caller is not a member or lacks the permission) and `requirePermission(ctx, permission)` (throws) for code that already holds a context. "Not a member" and "no such workspace" give the same answer.

### 4.2 Enforcement layers

| Layer | Purpose | Trusted? |
|---|---|---|
| UI `PermissionGate` | Hide controls | No — convenience only |
| `proxy.ts` | Redirect signed-out users early | No — optimistic only |
| DAL in Server Components, Server Actions, Route Handlers | Main authorization decision | Yes |
| RLS + `security definer` functions | Final safety net; holds if app code is wrong | Yes |

### 4.3 Data isolation rules

- Every tenant table has `workspace_id` and RLS (policy matrix in `DATABASE_SCHEMA.md`).
- IDs from the client are never trusted to belong to the current workspace. Queries always combine `id` **and** `workspace_id`.
- The admin client bypasses RLS, so code using it must receive the `workspaceId` from a trusted source (the job row or a verified session), never from request input.
- Storage paths start with the workspace ID and storage policies check it.
- Realtime uses private channels with RLS on `realtime.messages`; browsers can only receive (`DATABASE_SCHEMA.md` section 6.6).
- No `'use cache'` on tenant data. As built, `'use cache'` is not used anywhere in the code. Next.js is 16.4.6 in `package.json` (16.4.5 or later has the cross-tenant cache fix).
- The admin client may be imported only from `lib/**`, `app/api/**` and `features/**/worker.ts`; an ESLint rule (`no-restricted-imports` in `eslint.config.mjs`) enforces it.
- Automated test: `supabase/tests/010_cross_tenant.sql` — for each tenant table, the owner of workspace B and the anonymous role try select, insert, update and delete on workspace A's rows and must get nothing or an error.

## 5. OAuth security (social account connections)

| Risk | Control |
|---|---|
| CSRF on the callback (attacker links their account into the victim's workspace) | Random 32-byte `state`, stored only as SHA-256 in `oauth_states`, bound to user, workspace and platform, single use (one atomic `update`), 10-minute expiry (`lib/social/oauth/state.ts`). The callback requires a valid session of the same user. The state is consumed before the user is compared, so a state presented by the wrong user is burned. The workspace comes only from the consumed state row, never from the request, and membership and `accounts.connect` are checked again in the callback. |
| Authorization code interception | **Built difference: PKCE is not used.** The code for it exists (`lib/social/oauth/pkce.ts`, encrypted verifier column), but `PLATFORM_USES_PKCE` in `lib/social/registry.ts` is `false` for all four built platforms (Facebook, Instagram, LinkedIn, YouTube): their server-side web flows authenticate the code exchange with the client secret (see `SOCIAL_API_INTEGRATIONS.md`). The exchange happens only on the server. |
| Open redirect after connect | Only stored relative `redirect_to` values are used (database check constraint plus a check in code). |
| Code or state leaking through a URL | Callback redirects carry only a short result code and are sent with `Cache-Control: no-store` and `Referrer-Policy: no-referrer`. A signed-out callback is not kept as the `next` target. Nothing logs the code, the state or a token. |
| Redirect URI tampering | Exact redirect URIs registered at each platform; one per environment. (No platform app has been registered yet.) |
| Over-broad access | Request only the scopes needed for enabled features; store `granted_scopes`; derive capabilities from what was actually granted. |
| App secret exposure | Platform client secrets only in server environment variables. Token exchange only on the server. |
| Wrong account selected | Explicit selection screen when several Pages or channels are returned. Until the person has chosen, the token set waits encrypted on the consumed `oauth_states` row (bound to that row, user and workspace) and the browser sends back only the ids it picked. |
| Leftover access after disconnect | `revokeAndDeleteCredentials()`: call the platform revoke endpoint where the adapter has one, then delete the credentials row whatever the platform answered; the account is marked `disconnected`, its pending jobs are cancelled, and `social_account.disconnected` is written to the audit log. |
| Platform compliance | Meta data-deletion callback (`/api/webhooks/meta/data-deletion`: `signed_request` verified with HMAC-SHA256 in constant time against the Facebook and the Instagram app secret; a confirmation code is returned only after the deletion succeeded), public privacy, terms and data-deletion pages. |
| Abuse of the connect start | 10 starts per hour per user (section 10). |

## 6. Encrypted credentials

Full design: `DATABASE_SCHEMA.md` section 7. Summary:

- AES-256-GCM, random 12-byte IV per value, row ID as additional authenticated data (`lib/security/encryption.ts`).
- Key versions in `TOKEN_ENCRYPTION_KEYS` (a JSON map of version → base64 32-byte key; `config/env.ts` refuses a key of another length and an active version without a key). New values use the active version; reads use the version stored in the value.
- Rotation: `reencryptCredentials()` in `tokens.ts` re-encrypts one row with the active version. **Not built:** a job or script that runs it over all rows, so "rotation without downtime" is designed but not finished.
- Ciphertext in `social_account_credentials`: RLS on, no policies, grants revoked. A check constraint enforces the ciphertext format.
- Social tokens are decrypted only in `lib/social/oauth/tokens.ts`; decrypted values leave the module wrapped in `Secret`.
- Token refresh uses a per-account database lock (`refresh_locked_until`, 60 seconds, taken with one atomic `update`) so rotating refresh tokens are never used twice.
- Tokens never appear in logs, errors, audit entries, API responses or client bundles. The logger (`lib/logger.ts`) replaces the whole value of any property whose name contains `token`, `secret`, `authorization`, `cookie`, `password`, `api key`, `credential`, `signature`, `verifier`, `private key` or `encryption key`; it also masks email addresses and `Bearer` / `Basic` values inside strings. The HTTP wrapper (`lib/social/http.ts`) logs only method, host, path template, status and duration, never the query string, headers or body.

## 7. Input validation

- Every Server Action and Route Handler parses its input with a **Zod** schema. The schemas live next to the feature in `features/<x>/schemas.ts`; shared pieces (workspace slug, ids) are in `lib/validations/common.ts`. Unknown keys are stripped. The workspace actions authorise first (`authorizeAction`: session → membership → permission) and validate the rest of the input after that, so a caller without access does not learn whether the input was valid.
- `FormData` values are never used raw.
- Text limits are enforced on the server (post content, names, AI prompts). Platform-specific limits come from the capability matrix.
- IDs are validated as UUIDs. Enumerations use `z.enum`.
- `platform_options` JSON is validated by a per-platform schema before it is stored.
- File uploads: allowed MIME types and maximum size are enforced by the Storage bucket configuration and re-checked on the server when the asset is confirmed (the server reads the object's real metadata; it does not trust the browser's claim).
- All database access is through the Supabase client or parameterised SQL functions. No string-built SQL.
- URLs entered by users (`link_url`) must be `https:` or `http:`; the server never fetches user-supplied URLs (no link-preview fetching in version 1), which avoids server-side request forgery. If link previews are added later, they need an allow/deny design first.

## 8. CSRF

- **Server Actions:** Next.js only accepts `POST` and compares the `Origin` header with the host. Together with the session cookie's `SameSite` setting this blocks cross-site form posts. `experimental.serverActions.allowedOrigins` is not set.
- **Route Handlers that act for a signed-in user** are rare: the analytics export (a read) and the social OAuth callback (protected by `state`). Any future handler that changes state must require `POST` and verify `Origin` against the app URL with `verifyRequestOrigin()` in `lib/security/origin.ts`. The helper exists and is unit-tested; no route needs it yet.
- **OAuth callbacks:** protected by `state`.
- **Webhooks and cron:** no cookies involved; protected by signature or secret.
- `GET` handlers never change state, with one documented exception: OAuth and email-confirmation callbacks, which are protected by single-use tokens.

## 9. XSS and content security

- React escapes all rendered text. `dangerouslySetInnerHTML` is forbidden by the ESLint rule `react/no-danger`; the only use is the tiny theme script in `app/layout.tsx`, which is a static string.
- Comments, messages, AI output and platform profile names are always rendered as plain text. Links inside them are created by the safe linkifier in `features/engagement/linkify.ts`: it returns React nodes (never HTML), links only absolute `http(s)` URLs without a user name or password, and adds `rel="noopener noreferrer nofollow"`.
- Remote images: `images.remotePatterns` in `next.config.ts` allows only the Supabase project's Storage path. **Built difference:** platform CDNs are not in the list, and `next/image` is not used by any component yet. Platform avatars come from many hosts, so `components/ui/avatar.tsx` renders them with a plain `<img>` (`loading="lazy"`, `referrerPolicy="no-referrer"`). The comment and inbox queries pass avatar addresses through `toSafeImageSrc()` (`https:` only); whether every other place that shows an avatar does the same was not verified.
- Security headers are set for every path in `next.config.ts` (`headers()`):

| Header | Value | State |
|---|---|---|
| `Strict-Transport-Security` | `max-age=63072000; includeSubDomains; preload` | Built |
| `X-Content-Type-Options` | `nosniff` | Built |
| `Referrer-Policy` | `strict-origin-when-cross-origin` | Built |
| `Permissions-Policy` | `camera=(), microphone=(), geolocation=()` | Built |
| `X-Frame-Options` | `DENY` | Built |
| `Content-Security-Policy` | Design: `default-src 'self'; script-src 'self' 'nonce-…' 'strict-dynamic'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://<project>.supabase.co https://<platform CDNs>; connect-src 'self' https://<project>.supabase.co wss://<project>.supabase.co; frame-ancestors 'none'; base-uri 'self'; form-action 'self'` | Built without a nonce. A static policy is set in `next.config.ts` from `lib/security/csp.ts`: `default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https: <supabase>; connect-src 'self' <supabase http and ws>; object-src 'none'; frame-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'` |

**The Content Security Policy is implemented without a nonce.** Next.js documents nonce-based CSP as incompatible with Partial Prerendering: every page here has a prerendered shell (Cache Components), and scripts in a prerendered shell cannot carry a nonce that changes per request. A trial of the strict policy in report-only mode showed that it would block the framework's own inline bootstrap scripts on every page. The policy therefore allows inline scripts. What it still forbids: scripts from any other origin, `eval` (production), plugins, framing, `<base>` changes, form posts to other sites, and connections to anything but the app and Supabase. What it does not stop: an injected inline script, so React's escaping and the ban on `dangerouslySetInnerHTML` remain the defence against XSS. Images are allowed from any `https` host because avatars and previews come from platform CDNs. In development the policy also allows `eval` and the dev websocket. Zod runs with `jitless` in the browser (`instrumentation-client.ts`) so its eval probe is not reported. Verified by `lib/security/csp.test.ts` and `tests/e2e/security-headers.spec.ts` (no violation on public and signed-in pages; a script from another origin is blocked). A nonce-based strict policy would require giving up Cache Components and rendering every page on each request; that is a product decision and has not been taken.

## 10. Rate limiting (without Redis)

| Layer | Tool | Protects |
|---|---|---|
| Edge | Vercel WAF rate-limit rules (Pro: up to 40 rules; fixed window; by IP) | `/login`, `/register`, `/forgot-password`, `/api/webhooks/*`, general flood protection. **Not configured:** nothing is deployed |
| Auth | Supabase Auth built-in limits. CAPTCHA is **not built** | Credential stuffing, email flooding |
| Application | `rateLimit(name, subjectId)` in `lib/security/rate-limit.ts` → `check_rate_limit` on Postgres (`rate_limit_counters`) | Per-user and per-workspace limits on Server Actions and the export route. **Built** |
| Plan | `assertWithinLimit()` in `features/billing/limits.ts` (metrics: members, social accounts, automations, scheduled posts, AI credits, storage), `consume_ai_credits()` (`lib/ai/usage.ts`), and the limit check inside `schedule_post()` | Plan limits. **Built**; the limit values in the plan rows are placeholders |
| Outbound | The HTTP wrapper parses `Retry-After` and the `x-rate-limit-*` headers of every platform answer and the adapters turn them into a retry time on the error | Backing off when a platform says so. **Built difference:** there is no stored per-account budget that is counted down before a call |

Application limits as built (`RATE_LIMITS` in `config/limits.ts`). Fixed windows aligned to the epoch; the counter key is `<rule>:<scope>:<id>`:

| Rule | Limit | Applied in |
|---|---|---|
| `aiGeneration` | 20 per minute per user (plus monthly credits per plan) | every AI Studio generation and AI reply suggestion through `features/ai-studio/run-ai.ts`; `predictDraftAction` in `features/predictions/actions.ts` |
| `postWrite` | 60 per minute per user | posts: create, update, delete, duplicate, submit for approval, approve, reject; scheduler: schedule, reschedule, cancel, publish now, retry, resolve verification; media: create upload, complete upload, update, delete; AI Studio: `createDraftFromAiAction`, `createCampaignDraftsAction` |
| `oauthConnectStart` | 10 per hour per user | `startConnectAction` |
| `teamInvitation` | 20 per hour per workspace | `inviteMemberAction`, `resendInvitationAction` |
| `engagementReply` | 30 per minute per user | `replyToCommentAction`, `hideCommentAction`, `deleteCommentAction`; `sendMessageAction`; `approveSuggestionAction`, `rejectSuggestionAction` |
| `dataExport` | 5 per hour per user | `GET /api/exports/analytics` (answers `429` with `Retry-After`) |

A refused action returns `RATE_LIMITED` with `retryAfterSeconds` (the seconds left in the window) and is written to the server log.

**The limiter fails open:** when the counter cannot be reached, the action is allowed and the problem is logged. The limits protect against abuse, they are not an authorization check, and a database problem must not also lock every user out of writing.

No application rate limit is applied to: the auth actions (Supabase Auth limits only), workspace create / update / delete, role changes and member removal, assigning or changing the status of comments and conversations, profile and settings, notifications, and the automation actions.

A Postgres counter costs one small write per protected action. That is acceptable for these volumes; it is not used on read paths.

Note for when WAF rules are added: a rule that challenges or denies can also block cron and webhook calls. Those paths must be excluded from challenge rules; they rely on their own authentication.

## 11. Webhook signature validation

| Platform | Check |
|---|---|
| Meta (Facebook, Instagram) | **Built.** `X-Hub-Signature-256` = `sha256=` + lower-case hex HMAC-SHA256(raw body, app secret). GET verification handshake with `hub.mode=subscribe` and `hub.verify_token` (compared in constant time) → echo `hub.challenge`. (`lib/social/meta-shared/webhooks.ts`) |
| LinkedIn | **Built, not verified against a real app.** Header `X-LI-Signature` = bare lower-case hex of HMAC-SHA256 over the string `"hmacsha256=" + <raw body>`, keyed with the client secret (the Company Pages app's secret and the member app's secret are both tried). GET validation: `?challengeCode=…` is answered with `{ challengeCode, challengeResponse }`, where the response is the HMAC of the code. Only codes made of `A–Z a–z 0–9 _ -` (1–128 characters) are signed, because the same secret signs deliveries and a caller-chosen string must never be able to form a valid delivery signature. LinkedIn push needs an approved webhook use case; until then comments are polled. |
| YouTube PubSubHubbub | **Built, not verified against a real hub.** `X-Hub-Signature: sha1=<hex>` = HMAC-SHA1(raw body, `hub.secret`). The secret is `YOUTUBE_PUSH_SECRET` when set (at least 32 characters), otherwise a value derived one-way from the Google client secret. The GET challenge is echoed only when the topic is the feed of a channel that is connected (subscribe) or no longer connected (unsubscribe), so nobody else can switch a connected channel's push off. A notification is treated as a hint; the video is re-read through the Data API. |
| Meta data-deletion callback | **Built.** `POST /api/webhooks/meta/data-deletion`: `signed_request` = `<base64url signature>.<base64url payload>`, HMAC-SHA256 of the encoded payload with the app secret, compared in constant time. |
| Threads, WhatsApp, Telegram, X | **Not built.** There is no adapter for these platforms, so the webhook route answers `404` for them. |

Common rules, as built in `app/api/webhooks/[platform]/route.ts`:
1. A platform that is unknown, switched off (`ENABLED_PLATFORMS`) or has no webhook support answers `404`.
2. Read the raw body with `await request.text()` **before** parsing. Compute the signature on those exact bytes. A body over 2,000,000 characters answers `413`.
3. Compare with `crypto.timingSafeEqual` (inside the adapter's `verifyWebhook`).
4. On a wrong signature return `401` and store nothing. A failed GET handshake answers `403`.
5. On success store the events in `webhook_events` (one row per normalised event, unique on platform + dedupe key; a delivery with no event the app handles is stored once by the hash of its body with status `ignored`), return `200 { received: true }` at once, process the new rows in `after()`. If the events cannot be stored, answer `503` so the platform delivers again.
6. Processing is idempotent: a duplicate delivery stores nothing new; comments are upserted on their external IDs and messages go through `ingest_message()`.
7. A failed event is retried by the engagement sync job with back-off (`webhook_events.attempts` / `next_attempt_at`).
8. The event is mapped to a social account by the platform's account ID. Unknown accounts are ignored.

## 12. Cron endpoint protection

- All seven `/api/cron/*` routes (`publish`, `run-automations`, `sync-engagement`, `refresh-tokens`, `sync-analytics`, `train-predictions`, `cleanup`) go through one entry point, `handleCronRequest()` in `lib/cron/run-job.ts`: verify the secret first → answer `202 { accepted: true, runId }` at once → run the job in `after()` → record a heartbeat row. Each route accepts `POST` (pg_cron) and `GET` (Vercel Cron).
- The check (`lib/security/cron-auth.ts`) requires `Authorization: Bearer <CRON_SECRET>`; `401 { error: "unauthorized" }` otherwise. Both sides are reduced to a fixed-length HMAC before `timingSafeEqual`, so the comparison time does not depend on the length or content of either value. When no secret is configured every call is rejected.
- `CRON_SECRET` must be at least 32 characters (`config/env.ts`), is used for nothing else, and is meant to be stored in Vercel (Secret type) and in Supabase Vault (`cron_secret`, next to `app_base_url`).
- Changing it needs a redeploy on Vercel (the value is captured at build time for Vercel Cron) and an update in Vault. The route accepts `CRON_SECRET` **and** an optional `CRON_SECRET_PREVIOUS` so rotation has no gap; every candidate is checked without stopping early.
- Cron routes are excluded from the `proxy.ts` matcher and are not referenced by client code.
- Every cron route is meant to be idempotent and safe under overlapping runs (database locks, `for update skip locked`).
- A failed job stores only the error's name in the heartbeat row; details stay in the server log.
- Preview deployments do not receive cron calls (the Vault URL points at production only). Not exercised: nothing is deployed and no Vault secret has been set on a hosted project.

## 13. Secrets and environment variables

| Rule | Detail |
|---|---|
| Public vs secret | Only values that are safe in a browser get the `NEXT_PUBLIC_` prefix: Supabase URL, publishable key, app URL, enabled auth providers. |
| Server-only | Everything else. Read through `config/env.ts` (`server-only`), which validates all variables with Zod and exports a typed object; the browser-safe values are in `config/env.client.ts`. Parsing is lazy, and `instrumentation.ts` validates at server start (not during `next build`). Every secret is optional at parse time so the app starts locally; code that needs one calls `requireEnv('NAME')`, which throws an error naming the variable. Error messages name variables and never include values. An ESLint rule forbids `process.env` outside the two env files and a short list of config and test files. |
| Storage | Vercel environment variables, type "Secret" for all secrets, separate values for Production and Preview (not set up yet: nothing is deployed). Local values in `.env.local` and `.env.development.local` (git-ignored; `.gitignore` ignores `.env*` except `.env.example`). |
| Per environment | Different Supabase projects, different platform apps or redirect URIs, different encryption keys for production and non-production. |
| Testing switch | `SOCIAL_API_BASE_URL_OVERRIDE` sends platform calls to the mock platform server. `config/env.ts` refuses to start with it set when `VERCEL_ENV` is `production`. |
| Never | In Git, in client bundles, in logs, in error messages, in `seed.sql`. |
| Scanning | Secret scanning on the GitHub repository and a pre-commit check for common key patterns. **Not set up** in this repository. |
| Rotation | Documented steps for each secret in `DEPLOYMENT_GUIDE.md`. Rotate at once if a leak is suspected. |

The full list is in the root `.env.example`.

## 14. Audit logs

Written to `activity_logs` by server code: `logActivity()` in `lib/audit/log.ts` (admin client) and `private.log_activity()` inside database functions. Append-only: database triggers reject update, delete and truncate for every role, including the secret key. Readable by owners and admins (`audit.read`) in Settings → Audit log.

The action names the code writes today:

| Area | Actions recorded |
|---|---|
| Auth and profile | `auth.password_changed` (Settings; account-level entry without a workspace). Not recorded: a password set through the reset link (server log only), sign-in from a new device, MFA change and account deletion (those features are not built) |
| Workspace | `workspace.created`, `workspace.updated`, `workspace.deleted`, `workspace.ownership_transferred` (written by `set_member_role`). No "plan changed": there is no billing feature |
| Team | `member.invited`, `invitation.resent`, `invitation.revoked`, `member.joined`, `member.role_changed` (written by `set_member_role`), `member.removed`, `member.left` |
| Social accounts | `social_account.connected`, `social_account.reconnected`, `social_account.renamed`, `social_account.disconnected`, `social_account.token_refresh_failed`, `social_account.needs_reauth`, `social_account.data_deletion_requested` |
| Media | `media.uploaded`, `media.updated`, `media.deleted` |
| Posts | `post.created`, `post.edited`, `post.duplicated`, `post.submitted`, `post.approved`, `post.rejected`, `post.scheduled`, `post.rescheduled`, `post.schedule_cancelled`, `post.deleted`, `post.publish_requested`, `post.published`, `post.publish_failed`, `post.publish_missed`, `post.publish_retried`, `post.needs_verification`, `post.marked_published`, `post.verification_retried` |
| Engagement | `comment.replied`, `comment.hidden`, `comment.unhidden`, `comment.deleted`, `message.sent`, `ai_reply.approved`, `ai_reply.rejected` |
| AI and predictions | `ai.campaign_drafts_created`, `prediction.created`. Single AI generations are recorded in `ai_generations`, not in the audit log |
| Automations | `automation.created`, `automation.updated`, `automation.deleted`, `automation.activated`, `automation.paused`, `automation.auto_paused`, `automation.auto_send_enabled`, `automation.auto_send_disabled` (the last two written by the database functions) |
| Data | `analytics.exported` |
| Security | **Built difference:** permission denials, rejected webhook signatures and rate-limit refusals are written to the server log (`lib/logger.ts`), not to `activity_logs`. There is no burst or repeat detection |

Each entry stores actor, actor type (`user`, `system`, `automation`, `webhook`), action, entity, a metadata summary, IP address (first address of `X-Forwarded-For`, or `X-Real-IP`, only when it is a real IP address) and user agent (cut to 512 characters). Entries written by database functions have no IP address or user agent.

What `logActivity()` guarantees:

- It never stores tokens, passwords or message bodies: metadata keys that look secret (the logger's rule, section 6) become `[REDACTED]`, and content keys (`body`, `content`, `text`, `message`, `caption`, `html`, `comment`, `reply`, `prompt`, `raw`) become `[OMITTED]`. Strings are cut at 500 characters, arrays at 50 items, depth at 5.
- The action name must match the same pattern as the database check constraint, or the entry is refused.
- It never throws: a failed audit write is logged and the action continues. An audit entry is therefore best effort, not transactional with the change it describes (the entries written inside database functions are transactional).

## 15. Additional controls

- **Dependencies:** minimal list (ten runtime dependencies in `package.json`); lockfile committed; new dependencies need a reason in the pull request. `npm audit` in CI and automated update pull requests are **not set up**.
- **Supabase project hardening** (a checklist for the first hosted deployment; none of it has been done, because the hosted project has no schema applied): enforce SSL, restrict exposed schemas to `public` (and `storage`), keep `private` unexposed, enable leaked-password protection and CAPTCHA, custom SMTP, review the Security Advisor before each release, enable Point-in-Time Recovery when the plan allows. Locally, `supabase/config.jsonc` exposes only `public` and `graphql_public`.
- **Error messages:** generic for users, detailed in server logs with a digest (`onRequestError` in `instrumentation.ts` logs route and digest, never request headers or the query string).
- **Notifications that cannot be switched off** (`ALWAYS_DELIVERED_NOTIFICATIONS` in `lib/notifications/preferences.ts`): `account.needs_reauth` (and the older `account_needs_reauth`) — a connected account stopped working and its posts are paused — and every `invitation.*` type. Both channels count as switched on for them whatever the user's settings say (an email is still sent only when the calling code asks `notify()` for one). A notification type that belongs to no settings category is also always delivered, so a switch never swallows something the user was not asked about. Everything else follows the five category switches (publishing, approvals, accounts, team, limits; both channels on by default). The invitation email itself is not a notification and has no switch.
- **Privacy:** store only the platform data needed for the features; documented retention periods (`DATABASE_SCHEMA.md` section 10). Built: the Meta data-deletion callback, CSV export of analytics, soft delete of a workspace. **Not built:** a full data export per workspace, hard delete of a workspace's rows and files, deletion of a user account.
- **Backups:** Supabase daily backups (Pro, 7 days). A restore drill is part of the launch checklist. Not applicable yet: no hosted data exists.
- **Incident response:** if tokens may be exposed — rotate the encryption key version, force all accounts to `needs_reauth`, revoke at platforms where possible, notify affected workspaces. The key rotation step needs the re-encrypt job that is not built yet (section 6). `PUBLISHING_PAUSED=true` is the environment switch for pausing publishing during an incident.

## 16. Performance requirements

### 16.1 Targets

| Metric | Target |
|---|---|
| Largest Contentful Paint (dashboard pages, p75) | under 2.5 s |
| Interaction to Next Paint (p75) | under 200 ms |
| Cumulative Layout Shift | under 0.1 |
| Server response for a list page (p95) | under 600 ms |
| Typical list query in Postgres (p95) | under 100 ms |
| Publishing delay after scheduled time | under 2 minutes in normal operation |

### 16.2 Techniques

| Area | Rule |
|---|---|
| Server-side rendering | Pages are Server Components. Data is fetched on the server, in parallel (`Promise.all`), close to where it is used. |
| Streaming | Each slow widget has its own `<Suspense>` with a skeleton; the shell paints first (partial prerendering is the default with Cache Components). |
| Client JavaScript | `'use client'` only on interactive leaves. Design: heavy client parts (calendar, charts, composer preview, command palette) load with `next/dynamic`. **Not built:** `next/dynamic` is not used anywhere in the code. |
| Pagination | Keyset (cursor) pagination on `(created_at, id)` or the relevant sort column for every list. Default page size 25, maximum 100. No `offset` on large tables. No unbounded queries. |
| Database indexes | Every foreign key, every RLS column, and every filter + sort combination used by a list has an index (listed per table in `DATABASE_SCHEMA.md`). Partial indexes for queue tables. |
| Efficient queries | Select named columns, never `*`. Fetch related rows with a single nested select or an RPC, never a loop of queries. Aggregations for the dashboard and analytics run in SQL functions, not in JavaScript. |
| RLS performance | `(select auth.uid())` wrapping, set-based membership helper, `to authenticated`, explicit filters in every query. |
| Caching | Tenant data: not cached (decision D8). Static assets: immutable caching by Vercel. Design for public and marketing data: `'use cache'` with `cacheLife`; as built, `'use cache'` is not used anywhere (`cacheComponents` is on in `next.config.ts`). |
| Analytics reads | Charts read pre-aggregated daily rows from `analytics_snapshots`; nothing calls a platform API during page render. |
| Images | Design: `next/image` with explicit sizes; thumbnails for the media grid (Supabase image transformations on Pro, or pre-generated thumbnails stored at upload time). As built, no component uses `next/image` (section 9); how the media grid loads its previews was not verified for this document. |
| Lazy loading | Images below the fold, long lists rendered in pages, drawers and dialogs mounted when opened. |
| Fonts | `next/font` (Inter and JetBrains Mono in `app/layout.tsx`; self-hosted, no layout shift). |
| Error boundaries | `error.tsx` per route segment and `global-error.tsx` at the root. One failing widget must not blank the page. |
| Loading skeletons | `loading.tsx` per route segment and skeleton fallbacks for every `<Suspense>`. |
| Background work | Anything slow (publishing, sync, AI batch, training) runs in cron-triggered handlers, never in a user's request. |
| React Compiler | Left off: `reactCompiler` is not set in `next.config.ts`. |

### 16.3 Verification

**None of the targets in 16.1 has been measured.** Nothing is deployed, so there are no real-user numbers, and no load test or volume seed exists in the repository. The steps below are still to do:

- `EXPLAIN (ANALYZE)` reviewed for every list query against a seeded database with realistic volume (for example 100,000 posts, 1,000,000 snapshot rows).
- Supabase Performance Advisor and index advisor checked before each release.
- Vercel Speed Insights for real-user Web Vitals.
- A bundle-size check in CI flags unexpected growth of client JavaScript (not set up).

What is checked automatically today: the pgTAP file `001_schema_security.sql` has an index section (section "8. Indexes"), and CI builds the app.

## 17. Security review checklist (every pull request)

- [ ] New Server Action or Route Handler: authenticates, authorises with `requirePermission`, validates input with Zod.
- [ ] New table: RLS enabled, policies for each operation, indexes on policy columns, cross-tenant test added.
- [ ] Queries filter by `workspace_id` explicitly.
- [ ] No use of the admin client outside allowed folders; where used, `workspaceId` comes from a trusted source.
- [ ] No secret, token or personal data in logs, errors or audit metadata.
- [ ] No new `NEXT_PUBLIC_` variable that holds a secret.
- [ ] External input (webhooks, platform data, AI output) is rendered as text and validated.
- [ ] New webhook or cron route verifies its signature or secret before any work.
- [ ] User-visible state changes are written to `activity_logs`.
- [ ] No `'use cache'` on tenant data.

## 18. Official references used

| Topic | URL |
|---|---|
| Next.js data security | https://nextjs.org/docs/app/guides/data-security |
| Next.js authentication | https://nextjs.org/docs/app/guides/authentication |
| Server Actions configuration | https://nextjs.org/docs/app/api-reference/config/next-config-js/serverActions |
| Supabase server-side auth for Next.js | https://supabase.com/docs/guides/auth/server-side/nextjs |
| Supabase auth rate limits | https://supabase.com/docs/guides/auth/rate-limits |
| Supabase redirect URLs | https://supabase.com/docs/guides/auth/redirect-urls |
| Supabase MFA | https://supabase.com/docs/guides/auth/auth-mfa |
| Supabase production checklist | https://supabase.com/docs/guides/deployment/going-into-prod |
| Supabase RLS | https://supabase.com/docs/guides/database/postgres/row-level-security |
| Vercel cron security (`CRON_SECRET`) | https://vercel.com/docs/cron-jobs/manage-cron-jobs |
| Vercel WAF rate limiting | https://vercel.com/docs/vercel-firewall/vercel-waf/rate-limiting |
| Vercel sensitive environment variables | https://vercel.com/docs/environment-variables/sensitive-environment-variables |
| Meta webhooks | https://developers.facebook.com/docs/graph-api/webhooks/getting-started |
| Telegram `setWebhook` | https://core.telegram.org/bots/api |

## 19. Addendum: security hardening after review (migration 18, 2026-12-01)

A security review of the finished code found no critical or high-severity flaw, and one class of medium-severity problem: some controls existed only in Server Actions, while table and function grants let a signed-in member perform the same write directly through the database API. Migration `20261130100200_security_hardening.sql` moves those controls into the database. Each refused direct write has a pgTAP test in `supabase/tests/120_security_hardening.sql`.

| Area | What is enforced in the database now |
|---|---|
| Media uploads | Members can no longer update `status`, `size_bytes`, `mime_type` or `kind` on `media_assets`; the server finalises an upload after reading the stored object. A Storage object is accepted only for a matching `media_assets` row in `uploading` created by the caller. |
| Scheduling | `schedule_post` refuses a post that is not `approved` when the workspace requires approval, refuses contributors and viewers, and checks and increments the plan counter under a row lock. It writes its own audit entry, as do `reschedule_post` and `cancel_scheduled_post`. |
| Post approval | `approved` can only be set through `approve_post`, which is audited and refuses a stale version. `reject_post` takes the same version check. A change to a post's variants or media moves `posts.updated_at`, so the version check covers them. |
| Automations | A trigger audits create, change, status change and delete, enforces the plan limit when a workflow becomes active, and switches auto-send off whenever the trigger, conditions or actions change. |
| Invitations | A trigger audits them, enforces the member-seat limit, caps expiry at 8 days and refuses reopening or re-tokening an accepted, revoked or expired invitation. `accept_invitation` also checks for a free seat. |
| Connected accounts | Members can no longer hard-delete a `social_accounts` row. Disconnect keeps the row and is done by the server. |

Audit entries written by the database carry no IP address or user agent.

Application-level changes from the same review:

- Changing a password in Settings requires the current password, verified on a separate client that stores no session.
- Rate limits: 14 rules in `config/limits.ts` (was 6). New ones cover invitations per user, accepting an invitation, creating a workspace, changing a password, account selection, comment and conversation triage, automation writes and draft predictions.
- `predictDraftAction` stores a result only for roles that may create posts; a viewer gets the estimate without a stored row.
- Webhook routes refuse an oversized `Content-Length` before reading the body.
- A Meta data-deletion request matches an Instagram account by its own id, and a Facebook Page only by the recorded login user id.
- The LinkedIn webhook challenge only signs plain token codes, so it cannot be used to obtain a delivery signature.
- `CRON_SECRET_PREVIOUS` must be at least 32 characters, like `CRON_SECRET`.
- An automation with a sentiment condition waits up to 15 minutes for the comment to be classified before deciding; a failed auto-send returns its slot of the daily cap when it is certain nothing was sent.

Still open after the review (accepted for now, not fixed):

- The Content-Security-Policy (added 2026-12-02) allows inline scripts; see section 9. No CAPTCHA widget, no multi-factor authentication, no WAF rules.
- Submitting or withdrawing a post, a publisher moving an approved post back to draft, and changing `workspaces.approval_required` can still be done by a direct write and are then audited only when done through the app.
- A member can reserve an upload and never complete it; the object is removed after 24 hours by the cleanup job and never counts as usable media.
- `retry_post_variant` and `resolve_variant_verification` are audited by the Server Action only.
- The review did not read every file. Not reviewed: the inbox, comments, analytics, predictions and maintenance workers, the per-platform adapters beyond signature checks, and the AI provider code.
