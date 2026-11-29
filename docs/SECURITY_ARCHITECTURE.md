# SocialFlow AI — Security and Performance Architecture

> Part of the SocialFlow AI blueprint. Read `PROJECT_CREATION_BLUEPRINT.md` first.
> Research date: 2026-11-28.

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
| Account takeover | Supabase Auth, CAPTCHA, rate limits, leaked-password protection, MFA for admins |
| Token theft from database, logs or browser | App-layer encryption, server-only modules, log redaction |
| Forged requests to callbacks, webhooks, cron | OAuth `state` + PKCE, signature checks, shared-secret check |
| Injection (XSS, SQL, prompt injection) | React escaping, CSP, parameterised queries, AI output treated as untrusted text |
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
| Session storage | Supabase session in cookies managed by `@supabase/ssr` (`getAll` / `setAll`). Cookies are `Secure`, `SameSite=Lax`, path `/`. |
| Session verification | `supabase.auth.getClaims()` on the server. `getSession()` is never trusted in server code. |
| Session refresh | `src/proxy.ts` → `updateSession()` on each matched request. |
| Password policy | Minimum 10 characters, leaked-password protection enabled in Supabase. |
| Email verification | Required before a workspace can be created. PKCE `token_hash` flow through `/auth/confirm`. |
| Enumeration | Sign-up, login and reset always return the same generic message. |
| Brute force | Supabase limits (sign-in and sign-up 30 per 5 minutes per IP; one email per user per 60 seconds), CAPTCHA on auth forms, plus a Vercel WAF rate-limit rule on `/login` and `/register`. |
| Redirects | `next` parameters must be relative paths that start with one `/` and not `//`. Supabase redirect allow-list uses exact production URLs. |
| MFA | TOTP offered to all; required for `owner` and `admin` in a later phase, enforced through the `aal` claim. |
| Sign-out | Server Action; clears cookies. "Sign out everywhere" uses the global scope. |
| Account deletion | Removes the profile, memberships, and (if sole owner) asks to transfer or delete workspaces first. |

## 4. Authorization

### 4.1 Role and permission matrix

| Permission | owner | admin | editor | contributor | viewer |
|---|:-:|:-:|:-:|:-:|:-:|
| `workspace.read` | ✅ | ✅ | ✅ | ✅ | ✅ |
| `workspace.update` | ✅ | ✅ | | | |
| `workspace.delete`, transfer ownership | ✅ | | | | |
| `billing.manage` | ✅ | | | | |
| `team.invite`, `team.remove`, `team.change_role` | ✅ | ✅ (not the owner's role) | | | |
| `accounts.connect`, `accounts.disconnect` | ✅ | ✅ | | | |
| `accounts.read` | ✅ | ✅ | ✅ | ✅ | ✅ |
| `media.upload` | ✅ | ✅ | ✅ | ✅ | |
| `media.delete` | ✅ | ✅ | ✅ | own | |
| `posts.create`, `posts.edit_own` | ✅ | ✅ | ✅ | ✅ | |
| `posts.edit_any`, `posts.delete_any` | ✅ | ✅ | ✅ | | |
| `posts.schedule`, `posts.publish` | ✅ | ✅ | ✅ | submits for approval | |
| `posts.approve` | ✅ | ✅ | ✅ | | |
| `engagement.read` (comments, inbox) | ✅ | ✅ | ✅ | ✅ | ✅ |
| `engagement.reply`, hide, assign | ✅ | ✅ | ✅ | | |
| `engagement.approve_ai_reply` | ✅ | ✅ | ✅ | | |
| `ai.use` | ✅ | ✅ | ✅ | ✅ | |
| `automations.manage` | ✅ | ✅ | | | |
| `automations.enable_auto_send` | ✅ | ✅ | | | |
| `analytics.read`, `predictions.read` | ✅ | ✅ | ✅ | ✅ | ✅ |
| `analytics.export` | ✅ | ✅ | ✅ | | |
| `audit.read` | ✅ | ✅ | | | |

The matrix lives in one file, `src/lib/dal/permissions.ts`, as a typed map. The same file is used by the server checks and by `PermissionGate` in the UI.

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
- Realtime uses private channels with RLS on `realtime.messages`.
- No `'use cache'` on tenant data. Next.js is pinned to 16.4.5 or later (cross-tenant cache fix).
- Automated test: for each table, a user from workspace B tries select, insert, update and delete on workspace A's rows and must get nothing or an error.

## 5. OAuth security (social account connections)

| Risk | Control |
|---|---|
| CSRF on the callback (attacker links their account into the victim's workspace) | Random 32-byte `state`, stored hashed in `oauth_states`, bound to user and workspace, single use, 10-minute expiry. The callback also requires a valid session of the same user. |
| Authorization code interception | PKCE (`S256`) on every platform that supports it. Verifier stored encrypted server-side. |
| Open redirect after connect | Only stored relative `redirect_to` values are used. |
| Redirect URI tampering | Exact redirect URIs registered at each platform; one per environment. |
| Over-broad access | Request only the scopes needed for enabled features; store `granted_scopes`; derive capabilities from what was actually granted. |
| App secret exposure | Platform client secrets only in server environment variables. Token exchange only on the server. |
| Wrong account selected | Explicit selection screen when several Pages or channels are returned. |
| Leftover access after disconnect | Call the platform revoke endpoint where available, delete the credentials row, log the action. |
| Platform compliance | Meta data-deletion callback, privacy policy and terms URLs, minimal data retention. |

## 6. Encrypted credentials

Full design: `DATABASE_SCHEMA.md` section 7. Summary:

- AES-256-GCM, random IV per value, row ID as additional authenticated data.
- Key versions in `TOKEN_ENCRYPTION_KEYS` (Vercel Secret environment variable); rotation without downtime.
- Ciphertext in `social_account_credentials`: RLS on, no policies, grants revoked.
- Decryption only in `src/lib/social/oauth/tokens.ts`.
- Token refresh uses a per-account database lock (`refresh_locked_until`) so rotating refresh tokens are never used twice.
- Tokens never appear in logs, errors, audit entries, API responses or client bundles. The logger redacts keys named like `token`, `secret`, `authorization`, `cookie`, `password`, and the HTTP wrapper logs only method, host, path template and status.

## 7. Input validation

- Every Server Action and Route Handler parses its input with a **Zod** schema from `src/lib/validations/` before any other work. Unknown keys are stripped.
- `FormData` values are never used raw.
- Text limits are enforced on the server (post content, names, AI prompts). Platform-specific limits come from the capability matrix.
- IDs are validated as UUIDs. Enumerations use `z.enum`.
- `platform_options` JSON is validated by a per-platform schema before it is stored.
- File uploads: allowed MIME types and maximum size are enforced by the Storage bucket configuration and re-checked on the server when the asset is confirmed (the server reads the object's real metadata; it does not trust the browser's claim).
- All database access is through the Supabase client or parameterised SQL functions. No string-built SQL.
- URLs entered by users (`link_url`) must be `https:` or `http:`; the server never fetches user-supplied URLs (no link-preview fetching in version 1), which avoids server-side request forgery. If link previews are added later, they need an allow/deny design first.

## 8. CSRF

- **Server Actions:** Next.js only accepts `POST` and compares the `Origin` header with the host. Session cookies are `SameSite=Lax`. Together these block cross-site form posts. `experimental.serverActions.allowedOrigins` is set only if a proxy domain requires it.
- **Route Handlers that act for a signed-in user** are rare (the analytics export is the only one in version 1, and it is a read). Any future handler that changes state must require `POST` and verify `Origin` against the app URL with the helper in `lib/security/origin.ts`.
- **OAuth callbacks:** protected by `state`.
- **Webhooks and cron:** no cookies involved; protected by signature or secret.
- `GET` handlers never change state, with one documented exception: OAuth and email-confirmation callbacks, which are protected by single-use tokens.

## 9. XSS and content security

- React escapes all rendered text. `dangerouslySetInnerHTML` is forbidden by an ESLint rule; the only exception is the tiny theme script, which is a static string.
- Comments, messages, AI output and platform profile names are always rendered as plain text. Links inside them are created by a safe linkifier that only allows `http(s)` and adds `rel="noopener noreferrer nofollow"`.
- Remote images (avatars, media previews) load through `next/image` with `images.remotePatterns` limited to Supabase Storage and the known platform CDNs.
- Security headers set in `next.config.ts` (`headers()`), with a per-request nonce for the Content Security Policy set in `proxy.ts`:

| Header | Value (starting point) |
|---|---|
| `Content-Security-Policy` | `default-src 'self'; script-src 'self' 'nonce-…' 'strict-dynamic'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://<project>.supabase.co https://<platform CDNs>; connect-src 'self' https://<project>.supabase.co wss://<project>.supabase.co; frame-ancestors 'none'; base-uri 'self'; form-action 'self'` |
| `Strict-Transport-Security` | `max-age=63072000; includeSubDomains; preload` |
| `X-Content-Type-Options` | `nosniff` |
| `Referrer-Policy` | `strict-origin-when-cross-origin` |
| `Permissions-Policy` | `camera=(), microphone=(), geolocation=()` |
| `X-Frame-Options` | `DENY` |

The CSP is first deployed in report-only mode in preview, then enforced.

## 10. Rate limiting (without Redis)

| Layer | Tool | Protects |
|---|---|---|
| Edge | Vercel WAF rate-limit rules (Pro: up to 40 rules; fixed window; by IP) | `/login`, `/register`, `/forgot-password`, `/api/webhooks/*`, general flood protection |
| Auth | Supabase Auth built-in limits + CAPTCHA | Credential stuffing, email flooding |
| Application | `private.check_rate_limit(key, max, window)` on Postgres (`rate_limit_counters`) | Per-user and per-workspace limits on Server Actions |
| Plan | `usage_counters` + `assertWithinLimit()` | Monthly quotas (AI credits, scheduled posts) |
| Outbound | Per-account platform budget tracked from response headers | Staying inside each platform's limits |

Default application limits (tunable in `src/config/limits.ts`):

| Action | Limit |
|---|---|
| AI generation | 20 per minute per user; monthly credits per plan |
| Post create or update | 60 per minute per user |
| Start OAuth connect | 10 per hour per user |
| Team invitations | 20 per hour per workspace |
| Comment or message reply | 30 per minute per user |
| Data export | 5 per hour per user |

A Postgres counter costs one small write per protected action. That is acceptable for these volumes; it is not used on read paths.

Note: a WAF rule that challenges or denies can also block cron and webhook calls. Those paths are excluded from challenge rules and rely on their own authentication.

## 11. Webhook signature validation

| Platform | Check |
|---|---|
| Meta (Facebook, Instagram, Threads, WhatsApp) | `X-Hub-Signature-256` = `sha256=` + HMAC-SHA256(raw body, app secret). GET verification handshake with `hub.verify_token` → echo `hub.challenge`. |
| Telegram | `X-Telegram-Bot-Api-Secret-Token` equals the random secret stored for that bot. |
| LinkedIn | Signature and challenge as described on the LinkedIn webhook page (confirm at build time). |
| X | As described for the X Activity API (confirm at build time). |
| YouTube PubSubHubbub | Verify the hub challenge; use `hub.secret` so notifications carry an HMAC signature. |

Common rules:
1. Read the raw body with `await request.text()` **before** parsing JSON. Compute the signature on those exact bytes.
2. Compare with `crypto.timingSafeEqual`.
3. On failure return `401` and store nothing.
4. On success store the event in `webhook_events` with a unique dedupe key, return `200` at once, process in `after()`.
5. Processing is idempotent: comments and messages are upserted on their external IDs.
6. The route maps the event to a social account by the platform's account ID. Unknown accounts are ignored.

## 12. Cron endpoint protection

- All `/api/cron/*` routes require `Authorization: Bearer <CRON_SECRET>`; compared in constant time; `401` otherwise.
- `CRON_SECRET` is at least 32 random bytes, used for nothing else, and stored in Vercel (Secret type) and in Supabase Vault.
- Changing it needs a redeploy on Vercel (the value is captured at build time for Vercel Cron) and an update in Vault. The route accepts `CRON_SECRET` **and** an optional `CRON_SECRET_PREVIOUS` so rotation has no gap.
- Cron routes are excluded from the `proxy.ts` matcher and are not listed in any sitemap or client code.
- Every cron route is idempotent and safe under overlapping runs (database locks).
- Preview deployments do not receive cron calls (the Vault URL points at production only).

## 13. Secrets and environment variables

| Rule | Detail |
|---|---|
| Public vs secret | Only values that are safe in a browser get the `NEXT_PUBLIC_` prefix: Supabase URL, publishable key, app URL, enabled auth providers. |
| Server-only | Everything else. Read through `src/config/env.ts`, which validates all variables with Zod at startup and exports a typed object. Feature code never reads `process.env` directly. |
| Storage | Vercel environment variables, type "Secret" for all secrets, separate values for Production and Preview. Local values in `.env.local` (git-ignored). |
| Per environment | Different Supabase projects, different platform apps or redirect URIs, different encryption keys for production and non-production. |
| Never | In Git, in client bundles, in logs, in error messages, in `seed.sql`. |
| Scanning | Secret scanning on the GitHub repository and a pre-commit check for common key patterns. |
| Rotation | Documented steps for each secret in `DEPLOYMENT_GUIDE.md`. Rotate at once if a leak is suspected. |

The full list is in the root `.env.example`.

## 14. Audit logs

Written to `activity_logs` by server code. Append-only (a database trigger rejects update and delete). Readable by owners and admins in Settings → Audit log.

| Area | Actions recorded |
|---|---|
| Auth and profile | Sign-in from a new device (later phase), password change, MFA change, account deletion |
| Workspace | Created, updated, deleted, ownership transferred, plan changed |
| Team | Invited, invitation revoked, joined, role changed, removed |
| Social accounts | Connected, reconnected, disconnected, token refresh failed, moved to `needs_reauth` |
| Posts | Created, edited, submitted, approved, rejected, scheduled, rescheduled, cancelled, deleted, published, failed, retried, marked as published manually |
| Engagement | Reply sent, comment hidden or deleted, AI reply approved or rejected |
| Automations | Created, changed, enabled, paused, auto-send enabled or disabled |
| Data | Export downloaded |
| Security | Permission denied on a mutation, webhook signature failure burst, rate limit exceeded repeatedly |

Each entry stores actor, action, entity, before/after summary, IP address and user agent. It never stores tokens, passwords or full message bodies.

## 15. Additional controls

- **Dependencies:** minimal list; lockfile committed; `npm audit` and automated update pull requests; new dependencies need a reason in the pull request.
- **Supabase project hardening:** enforce SSL, restrict exposed schemas to `public` (and `storage`), keep `private` unexposed, enable leaked-password protection and CAPTCHA, custom SMTP, review the Security Advisor before each release, enable Point-in-Time Recovery when the plan allows.
- **Error messages:** generic for users, detailed in server logs with a digest.
- **Privacy:** store only the platform data needed for the features; documented retention periods; data export and deletion per workspace.
- **Backups:** Supabase daily backups (Pro, 7 days). A restore drill is part of the launch checklist.
- **Incident response:** if tokens may be exposed — rotate the encryption key version, force all accounts to `needs_reauth`, revoke at platforms where possible, notify affected workspaces.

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
| Client JavaScript | `'use client'` only on interactive leaves. Heavy client parts (calendar, charts, composer preview, command palette) load with `next/dynamic`. |
| Pagination | Keyset (cursor) pagination on `(created_at, id)` or the relevant sort column for every list. Default page size 25, maximum 100. No `offset` on large tables. No unbounded queries. |
| Database indexes | Every foreign key, every RLS column, and every filter + sort combination used by a list has an index (listed per table in `DATABASE_SCHEMA.md`). Partial indexes for queue tables. |
| Efficient queries | Select named columns, never `*`. Fetch related rows with a single nested select or an RPC, never a loop of queries. Aggregations for the dashboard and analytics run in SQL functions, not in JavaScript. |
| RLS performance | `(select auth.uid())` wrapping, set-based membership helper, `to authenticated`, explicit filters in every query. |
| Caching | Public and marketing data: `'use cache'` with `cacheLife`. Tenant data: not cached (decision D8). Static assets: immutable caching by Vercel. |
| Analytics reads | Charts read pre-aggregated daily rows from `analytics_snapshots`; nothing calls a platform API during page render. |
| Images | `next/image` with explicit sizes; thumbnails for the media grid (Supabase image transformations on Pro, or pre-generated thumbnails stored at upload time). |
| Lazy loading | Images below the fold, long lists rendered in pages, drawers and dialogs mounted when opened. |
| Fonts | `next/font` (self-hosted, no layout shift). |
| Error boundaries | `error.tsx` per route segment and `global-error.tsx` at the root. One failing widget must not blank the page. |
| Loading skeletons | `loading.tsx` per route segment and skeleton fallbacks for every `<Suspense>`. |
| Background work | Anything slow (publishing, sync, AI batch, training) runs in cron-triggered handlers, never in a user's request. |
| React Compiler | Enabled (`reactCompiler: true`) after Phase 1 if the test suite stays green; otherwise left off. |

### 16.3 Verification

- `EXPLAIN (ANALYZE)` reviewed for every list query against a seeded database with realistic volume (for example 100,000 posts, 1,000,000 snapshot rows).
- Supabase Performance Advisor and index advisor checked before each release.
- Vercel Speed Insights for real-user Web Vitals.
- A bundle-size check in CI flags unexpected growth of client JavaScript.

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
