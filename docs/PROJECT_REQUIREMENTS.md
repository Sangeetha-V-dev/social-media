# SocialFlow AI — Project Requirements

> Part of the SocialFlow AI blueprint. Read `PROJECT_CREATION_BLUEPRINT.md` first.
> Research date: 2026-11-28.
> Status (2026-11-30): **built, not deployed.** All 21 modules have code. It is tested against the local Supabase stack, a mock platform server and a fake AI provider only: nothing is deployed, and no real social platform or AI provider has been called. Section 5.0 says, per module, what is built, what is partial and what is not built. The module tables in 5.1 to 5.21 remain the requirements.

## 1. Product summary

SocialFlow AI is a multi-tenant SaaS application. A team connects its social media accounts and manages posting, scheduling, comments, supported direct messages, AI-assisted writing, automation, and analytics from one dashboard.

**Users**

| Persona | Needs |
|---|---|
| Solo creator or small business owner | Schedule posts to several accounts quickly; get help writing captions |
| Social media manager | Plan a calendar, approve teammates' drafts, answer comments and messages in one place, report results |
| Agency | Separate workspace per client, roles for staff and clients, audit trail |
| Client or stakeholder (viewer) | See the calendar and reports without being able to change anything |

**Success criteria for the first release**
- A new user can register, create a workspace, connect an account, and schedule a post in under 5 minutes.
- A scheduled post is published within 2 minutes of its time in normal operation, exactly once.
- No user can ever see another workspace's data.
- Every platform limitation is shown honestly in the product.

## 2. Scope boundaries

**In scope:** the 21 modules in section 5.

**Out of scope for version 1** (documented so nobody builds them by accident):
- Paid advertising management (ads APIs).
- Social listening across accounts the user does not own.
- Publishing to Facebook Groups, personal Facebook timelines, WhatsApp Status or Channels, YouTube community posts, LinkedIn direct messages — the official APIs do not allow it.
- Scraping, browser automation, or any unofficial API.
- A public developer API for customers.
- Native mobile apps (the web app is responsive).
- Payment processing (the data model is ready; the provider is an open decision).
- Link-in-bio pages, URL shortener.

## 3. Assumptions

Where the brief was open, these assumptions were made. Change them here first if they are wrong.

| # | Assumption |
|---|---|
| A1 | Production runs on **Vercel Pro** and **Supabase Pro**. Vercel Hobby is non-commercial and its cron runs once a day; Supabase Free pauses after a week of inactivity and has no backups. Development can use free tiers. |
| A2 | The operator of SocialFlow AI is a registered business that can pass Meta Business Verification and LinkedIn's organisation checks. Without that, Instagram, Facebook, Threads and LinkedIn Pages work only for the developers' own test accounts. |
| A3 | The first release connects **Facebook Pages, Instagram, LinkedIn member profiles, and YouTube**. Other platforms follow by tier (`SOCIAL_API_INTEGRATIONS.md`). |
| A4 | The user interface is in English. Text is kept in a structure that allows translation later. |
| A5 | The AI provider is chosen by environment variable. The default adapter targets the Anthropic API. |
| A6 | Billing provider is not chosen yet. Plans and limits exist; checkout does not. |
| A7 | One Supabase project per environment (production, staging). Preview deployments use the staging project unless Supabase Branching is enabled. |
| A8 | Roles are fixed (owner, admin, editor, contributor, viewer). Custom roles are not required. |
| A9 | Video size is capped per plan (default 200 MB) even where a platform allows more, because uploads run inside serverless time limits. |
| A10 | Auth email (verification, password reset) is sent by Supabase through a custom SMTP provider configured in Supabase. Application email (invitations, alerts) is sent by `lib/notifications/mailer.ts` through an email provider's HTTPS API; the only adapter built is Resend. Neither is configured yet. |

## 4. Non-functional requirements

| Area | Requirement |
|---|---|
| Security | See `SECURITY_ARCHITECTURE.md`. RLS on every table; encrypted tokens; every server entry point authenticates, authorises and validates. |
| Performance | LCP under 2.5 s, INP under 200 ms (p75); list responses under 600 ms (p95); cursor pagination everywhere. |
| Reliability | Publishing is idempotent; a missed cron tick is recovered by the next one; failed jobs are visible and retryable. |
| Accessibility | WCAG 2.2 AA. |
| Responsiveness | Usable from 360 px width to large desktop. |
| Browser support | Chrome 111+, Edge 111+, Safari 16.4+, Firefox 128+. |
| Observability | Structured logs; job heartbeats; attempt history stored in the database. |
| Maintainability | Strict TypeScript; one pattern per need; feature folders; documentation updated with the code. |
| Privacy | Store only the platform data needed; retention periods defined; workspace export and deletion. |
| Honesty | No fabricated metrics, predictions, or platform capabilities. Missing data is shown as missing. |

## 5. Functional modules

Priority: **P0** = required for first usable release · **P1** = required for launch · **P2** = after launch.
Phase numbers refer to `DEVELOPMENT_ROADMAP.md`.

### 5.0 Built state per module (2026-11-30)

"Built" means the code exists and has automated tests that run locally (unit tests, pgTAP, integration tests against the local database and the mock platform, Playwright). It does **not** mean it has worked against a real platform, a real AI provider or a hosted environment: none of that has happened. Which acceptance criteria a test covers is marked in `DEVELOPMENT_ROADMAP.md`.

| # | Module | Built | Partial | Not built |
|---|---|---|---|---|
| 5.1 | Authentication | Sign-up with email confirmation, login, forgot and reset password, resend verification, sign-out (this device or everywhere), session refresh in `proxy.ts`, protected routes, safe `next` redirect, generic messages | OAuth login: the buttons and `signInWithOAuthAction` exist and show only for providers in `NEXT_PUBLIC_AUTH_PROVIDERS`; never tried with a real provider | CAPTCHA (the actions pass a token through; there is no widget and no provider). Custom SMTP is not configured |
| 5.2 | User Profile | Name, timezone, theme (light, dark, system); notification preferences; change password | — | Avatar upload (the `avatars` bucket and its policies exist; no action or form uses them), locale, delete account |
| 5.3 | Workspace Management | Create (name, slug, timezone), onboarding wizard, switcher, `/workspaces` list, edit name, default timezone and approval setting, delete (typed confirmation), transfer ownership | Logo: `updateWorkspaceAction` accepts a `logoPath`, but the settings form has no logo upload | Hard delete of a workspace 30 days after deletion (the cleanup job says it does not do this); workspace data export |
| 5.4 | Social Account Connections | For Facebook Pages, Instagram, LinkedIn member and YouTube: connect through OAuth, choose Pages or channels, status, granted permissions, token expiry, reconnect, rename, disconnect, hourly token refresh job, requirements shown before connecting, plan limit, feature flags. Tokens stored as AES-256-GCM ciphertext | Everything is exercised against the mock platform server only. PKCE is not used on any of the four server-side flows (see `SOCIAL_API_INTEGRATIONS.md`). Revoke on disconnect exists for YouTube only; Instagram webhooks are not unsubscribed on disconnect | Telegram bot token connect; manual "refresh account"; Meta deauthorize callback; LinkedIn Company Page connect; every Tier 2 and Tier 3 platform |
| 5.5 | Dashboard | Stat cards, upcoming posts, account health, "needs attention" list, setup checklist for a new workspace; each widget in its own Suspense boundary with an error boundary | — | "Recent performance" widget |
| 5.6 | Content Composer | Account selector, base text, per-account variants, media with order and alt text, platform options, live validation, live preview, save draft, autosave of an existing draft, duplicate, delete, submit for approval, approve, reject with a reason; posts list with status tabs, filters and bulk actions; post detail | — | Options for platforms without an adapter (for example a Pinterest board) |
| 5.7 | AI Content Studio | Captions, hashtags, rewrite, repurpose, ideas, campaign plan (creates drafts), "use in composer", assistant panel in the composer, credit display, credits and rate limits | Only the fake provider has been exercised end to end. The Anthropic adapter has unit tests with a mocked `fetch`; no real call has been made | — |
| 5.8 | Media Library | Direct upload to Storage (resumable for large files), folders, tags, search and filters, alt text, details drawer with "used in", delete protection for assets in scheduled posts, storage usage against the plan, picker dialog in the composer, cleanup of deleted and abandoned files | A large or interrupted upload has not been tested | — |
| 5.9 | Post Scheduler | Schedule with date, time and timezone; calendar with month, week and list views; drag or keyboard reschedule; cancel; filters; approval step; past and non-existent local times refused | — | Best-time hint in the schedule dialog |
| 5.10 | Publishing Management | Background publisher with atomic claim, retries with backoff, attempt history, terminal failure, "needs verification" and its resolution, publish now, manual retry, notifications, `PUBLISHING_PAUSED` switch, publisher health panel | The per-account rate budget is read by the publisher but nothing writes it. Media publishing cannot be exercised locally (adapters require `https` media URLs) | Publishing to a real platform has never happened |
| 5.11 | Unified Comment Management | Webhook and polling sync, filters by account, status and sentiment, reply, hide, delete, assign, mark read or archived, AI reply suggestion with approval, sentiment batch. Platforms: Facebook Pages, Instagram, YouTube | Sentiment has run only with the fake provider. LinkedIn comment code exists but cannot be reached (it needs Company Pages, which cannot be connected). YouTube push notifications: the endpoint exists but nothing subscribes a channel, so YouTube comments arrive by polling only | Manual "sync now" |
| 5.12 | Unified Inbox | Conversation list, thread, text reply, reply-window indicator enforced on the server, assign, status, unread counts, live update of an open thread, AI reply suggestion. Platforms: Messenger (Facebook Pages) and Instagram | — | Attachments in replies (replies are text only); the 7-day human-agent extension; every other platform |
| 5.13 | Automation Workflow Builder | Triggers: comment received, message received, post published, post failed, schedule. Conditions: platform, account, keyword, sentiment, new author, time of day. Actions: notify, assign to a member, archive, AI reply draft, send reply, send message, send template reply, create draft post. Dry run, run history, activate and pause, approval queue, caps, loop protection, stop after five failures, audited auto-send opt-in | Sending without approval (auto-send) is limited to the fixed-text reply actions on Facebook and Instagram, with a daily cap; without the opt-in they wait in the approval queue. AI drafts always wait for approval | Tag action |
| 5.14 | Social Media Analytics | Date range and account filters, KPI row, trend charts with table view, platform comparison, top posts, CSV export (restricted and audited), "—" for missing data, hourly sync job | Numbers have never been compared with a real platform | — |
| 5.15 | AI Performance Prediction | Baseline model (version 1) per account, nightly training and evaluation, promotion rule, "not enough data" state, estimate with range, sample size and confidence, best-time heatmap, model quality panel, real 7-day result filled in later | The "Predict" panel is on the predictions page, not inside the composer. No model has been trained on real data | Prediction v2 and later |
| 5.16 | Notifications | Bell with unread count, notifications page, live delivery over Realtime, per-user preferences, de-duplication, email through the mailer for the types that send email | Email needs `EMAIL_PROVIDER` (`resend` only), which is not configured; no email has been delivered | — |
| 5.17 | Team Management | Invite with a role, pending invitations, resend, revoke, accept, change role, remove, leave, transfer ownership, member limit by plan | The invitation email is sent only when an email provider is configured; otherwise the admin copies the link | — |
| 5.18 | Roles and Permissions | Five fixed roles, one permission matrix (`lib/dal/permissions.ts`), UI gating, server checks, RLS policies | — | — |
| 5.19 | Subscription-ready Architecture | Plan catalogue, limits, usage counters, limit checks (`LIMIT_REACHED`), pricing page, billing page with plan and usage | — | Checkout, billing portal, payment webhooks (no provider chosen) |
| 5.20 | Application Settings | Profile, workspace, notifications, security (password, sign out everywhere), billing, audit log; delete-workspace section | — | MFA (the security page says it is not available) |
| 5.21 | Audit Logs | Append-only `activity_logs`, viewer for owner and admin with filters and cursor pagination, 24-month retention purge | — | — |

Cross-cutting items that are **not built**: Content-Security-Policy with nonce, CAPTCHA, MFA, Vercel Firewall rules, `db-migrate.yml`, `e2e.yml`, monitoring and alerts, translations (the interface is English only). See `SECURITY_ARCHITECTURE.md` and `DEPLOYMENT_GUIDE.md` section 9.1.

---

### 5.1 Authentication

| Field | Detail |
|---|---|
| **Purpose** | Let people create an account and sign in safely. |
| **Features** | Email + password sign-up; email verification; login; forgot and reset password; optional OAuth login (shown only when configured); sign-out; session refresh; protected routes. |
| **User interactions** | Fill the register form → receive email → click the link → land in onboarding. Sign in. Request a reset link and set a new password. |
| **Database** | `auth.users` (Supabase), `profiles` (created by trigger). |
| **Backend** | Server Actions in `features/auth`; Route Handlers `/auth/confirm`, `/auth/callback`; `proxy.ts` with `updateSession()`; DAL `getSession()` using `getClaims()`. |
| **Frontend pages** | `/login`, `/register`, `/forgot-password`, `/reset-password`, `/verify-email`. |
| **API** | Section 4.1 and 3.1 of `API_DOCUMENTATION.md`. |
| **Security** | Generic messages (no account enumeration); CAPTCHA; rate limits; safe redirect validation; secure cookies; never trust `getSession()` on the server. |
| **Depends on** | Supabase project, custom SMTP. |
| **Priority** | P0 · Phase 2 |

### 5.2 User Profile

| Field | Detail |
|---|---|
| **Purpose** | Personal settings that follow the user across workspaces. |
| **Features** | Name, avatar, timezone, locale, theme (light, dark, system), notification preferences, change password, delete account. |
| **User interactions** | Edit the profile form; upload an avatar; switch theme from the user menu. |
| **Database** | `profiles`; Storage bucket `avatars`. |
| **Backend** | Server Actions in `features/profile`. |
| **Frontend pages** | `/w/[slug]/settings/profile`, `/w/[slug]/settings/notifications`, `/w/[slug]/settings/security`. |
| **API** | Section 4.2. |
| **Security** | Users can change only their own row; avatar path restricted to their own folder; account deletion blocked while sole owner of a workspace. |
| **Depends on** | Authentication. |
| **Priority** | P0 · Phase 2 |

### 5.3 Workspace Management

| Field | Detail |
|---|---|
| **Purpose** | The tenant boundary. All data belongs to a workspace. |
| **Features** | Create workspace (name, slug, timezone); switch workspace; edit name, logo, default timezone, approval setting; delete workspace; transfer ownership; onboarding flow. |
| **User interactions** | Onboarding wizard after first login; workspace switcher in the sidebar; workspace settings form. |
| **Database** | `workspaces`, `workspace_members`; functions `create_workspace`. |
| **Backend** | Server Actions in `features/workspaces`; DAL `requireWorkspace(slug)`. |
| **Frontend pages** | `/onboarding`, `/workspaces`, `/w/[slug]/settings/workspace`. |
| **API** | Section 4.3. |
| **Security** | Workspace slug in the URL is resolved to a membership on every request; unknown or foreign slugs return not-found; exactly one owner. |
| **Depends on** | Authentication, Subscription-ready Architecture (default plan). |
| **Priority** | P0 · Phase 2 |

### 5.4 Social Account Connections

| Field | Detail |
|---|---|
| **Purpose** | Connect and maintain the social accounts a workspace manages. |
| **Features** | Connect through official OAuth (or bot token for Telegram); choose which Pages or channels to add; show status, granted permissions, token expiry; reconnect; disconnect; automatic token refresh; per-platform requirements shown before connecting. |
| **User interactions** | "Connect account" → pick platform → read requirements → authorise at the platform → return → pick accounts. Reconnect from a warning banner. |
| **Database** | `social_accounts`, `social_account_credentials`, `oauth_states`. |
| **Backend** | Adapters in `lib/social/<platform>`; `startConnectAction`; callback Route Handler; cron `refresh-tokens`. |
| **Frontend pages** | `/w/[slug]/accounts`, `/w/[slug]/accounts/select`. |
| **API** | Sections 3.2 and 4.4. |
| **Security** | Single-use `state` bound to user and workspace (PKCE is not used by the four built platforms; see `SOCIAL_API_INTEGRATIONS.md`); tokens encrypted (AES-256-GCM) in a server-only table; least scopes; revoke on disconnect; only owner and admin can connect or disconnect. |
| **Depends on** | Workspace Management, Roles and Permissions; platform developer apps and their approvals. |
| **Priority** | P0 · Phase 4 |

### 5.5 Dashboard

| Field | Detail |
|---|---|
| **Purpose** | One screen that shows what needs attention and what is coming. |
| **Features** | Stat cards (scheduled, published this week, engagement, unread inbox); upcoming posts; recent performance; account health; "needs attention" list (failed posts, accounts to reconnect, approvals waiting); setup checklist for new workspaces. |
| **User interactions** | Click any item to go to its detail page. |
| **Database** | Reads `posts`, `scheduled_posts`, `social_accounts`, `analytics_snapshots`, `comments`, `conversations`; function `dashboard_summary`. |
| **Backend** | Queries in `features/dashboard`, each widget loaded in its own Suspense boundary. |
| **Frontend pages** | `/w/[slug]/dashboard`. |
| **API** | Queries only. |
| **Security** | Read-only; all roles; RLS-scoped. |
| **Depends on** | Accounts; progressively Posts, Scheduler, Engagement, Analytics (widgets appear as their modules ship). |
| **Priority** | P0 · Phase 5 |

### 5.6 Content Composer

| Field | Detail |
|---|---|
| **Purpose** | Write one post and adapt it for each selected account. |
| **Features** | Account selector; base text; per-platform variants; media attachments with order and alt text; platform options (YouTube title and privacy, Pinterest board, Instagram media type…); live validation against each platform's limits; live preview per platform; save draft; duplicate; submit for approval. |
| **User interactions** | Type, attach, switch platform tabs, fix validation warnings, then save, schedule or publish. |
| **Database** | `posts`, `post_variants`, `post_media`; function `create_post_with_variants`. |
| **Backend** | Server Actions in `features/posts`; adapters' `validatePost` and capability matrix. |
| **Frontend pages** | `/w/[slug]/create`, `/w/[slug]/posts`, `/w/[slug]/posts/[postId]`, `/w/[slug]/posts/[postId]/edit`. |
| **API** | Section 4.6. |
| **Security** | Zod validation; contributors edit only their own drafts; text rendered as plain text; `platform_options` validated per platform. |
| **Depends on** | Accounts, Media Library. |
| **Priority** | P0 · Phase 6 |

### 5.7 AI Content Studio

| Field | Detail |
|---|---|
| **Purpose** | Help users write faster and better. |
| **Features** | Caption generation; hashtag suggestions; rewrite (shorter, longer, tone, grammar); repurpose for other platforms; content ideas; campaign generation (creates drafts); usage and credit display. |
| **User interactions** | Use tools in the AI Studio page or the assistant panel inside the composer; insert a result into the composer and edit it. |
| **Database** | `ai_generations`, `usage_counters`. |
| **Backend** | `lib/ai` provider adapters and prompts; Server Actions in `features/ai-studio`. |
| **Frontend pages** | `/w/[slug]/ai-studio`; panel inside `/create`. |
| **API** | Section 4.8. |
| **Security** | API key server-only; credits and rate limits; input length caps; output treated as untrusted text; AI never publishes by itself. |
| **Depends on** | Composer, Subscription limits. |
| **Priority** | P1 · Phase 9 |

### 5.8 Media Library

| Field | Detail |
|---|---|
| **Purpose** | Store and reuse images and videos. |
| **Features** | Direct upload to Supabase Storage (resumable for large files); folders and tags; search and filter; alt text; details (size, dimensions, duration); "used in" list; delete with protection for assets in scheduled posts; storage usage against plan limit. |
| **User interactions** | Drag and drop files; pick media from the composer; edit details in a drawer. |
| **Database** | `media_assets`; Storage bucket `media` (private) with policies. |
| **Backend** | Server Actions `createUploadAction`, `completeUploadAction`; signed URLs for previews. |
| **Frontend pages** | `/w/[slug]/media`; picker dialog in the composer. |
| **API** | Section 4.5. |
| **Security** | Private bucket; path starts with workspace ID; storage RLS; MIME and size limits on the bucket and re-checked on the server; signed URLs with short lifetime. |
| **Depends on** | Workspace Management. |
| **Priority** | P0 · Phase 6 |

### 5.9 Post Scheduler

| Field | Detail |
|---|---|
| **Purpose** | Decide when a post goes out and see the plan on a calendar. |
| **Features** | Schedule with date, time and timezone; calendar (month, week, list); drag to reschedule; cancel; filters; approval step for contributors; best-time hint when predictions are available. |
| **User interactions** | Pick a time in the composer; drag a post on the calendar; open a post from the calendar. |
| **Database** | `scheduled_posts`; functions `schedule_post`, `reschedule_post`, `cancel_scheduled_post`. |
| **Backend** | Server Actions in `features/scheduler`; server-side timezone conversion. |
| **Frontend pages** | `/w/[slug]/calendar`; schedule dialog in the composer. |
| **API** | Section 4.6. |
| **Security** | Only publishers schedule; state changes through database functions; past times rejected. |
| **Depends on** | Composer, Accounts. |
| **Priority** | P0 · Phase 7 |

### 5.10 Publishing Management

| Field | Detail |
|---|---|
| **Purpose** | Publish due posts reliably, exactly once, and make every outcome visible. |
| **Features** | Background publisher; publish now; per-platform status; retry with backoff; attempt history; terminal failure handling; "needs verification" resolution; manual retry; notifications. |
| **User interactions** | Watch status change live; open a failed post, read the reason, fix and retry. |
| **Database** | `scheduled_posts`, `publishing_attempts`, `post_variants`; functions `claim_due_publish_jobs`, `complete_publish_job`, `fail_publish_job`; `pg_cron` job. |
| **Backend** | `/api/cron/publish`; `features/scheduler/worker.ts`; adapters' `publish`. |
| **Frontend pages** | `/w/[slug]/posts` (Failed tab), `/w/[slug]/posts/[postId]`. |
| **API** | Sections 3.4 and 4.6. |
| **Security** | Cron secret; idempotency; no tokens in logs; account-level concurrency limit. |
| **Depends on** | Scheduler, Accounts, Notifications. |
| **Priority** | P0 · Phase 7 |

### 5.11 Unified Comment Management

| Field | Detail |
|---|---|
| **Purpose** | Read and answer comments from all connected accounts in one list. |
| **Features** | Sync by webhook or polling; filter by account, status, sentiment; reply; hide; delete (where the platform allows); assign; mark read or archived; AI reply suggestion; sentiment label. |
| **User interactions** | Open a comment, read the thread, reply or ask for an AI draft. |
| **Database** | `comments`, `webhook_events`, `ai_reply_suggestions`. |
| **Backend** | Adapters' comment methods; webhook Route Handler; cron `sync-engagement`. |
| **Frontend pages** | `/w/[slug]/comments`. |
| **API** | Sections 3.3 and 4.7. |
| **Security** | Webhook signatures; comment text is untrusted input; reply permission; audit of replies, hides, deletes. |
| **Depends on** | Accounts; platform permissions for comments. |
| **Priority** | P1 · Phase 8 |

**Platform note:** available for Instagram, Facebook Pages, YouTube, Threads, LinkedIn Company Pages (with Community Management API), X (paid reads). Not available for Pinterest, LinkedIn member profiles, WhatsApp.

### 5.12 Unified Inbox

| Field | Detail |
|---|---|
| **Purpose** | Handle direct messages where the platform officially supports it. |
| **Features** | Conversation list; thread view; reply with text and supported attachments; reply-window indicator; assign; status (open, pending, closed, spam); unread counts; live updates; AI reply suggestion. |
| **User interactions** | Pick a conversation, read, reply before the window closes. |
| **Database** | `conversations`, `messages`, `webhook_events`. |
| **Backend** | Adapters' messaging methods; webhooks; Realtime Broadcast. |
| **Frontend pages** | `/w/[slug]/inbox`, `/w/[slug]/inbox/[conversationId]`. |
| **API** | Sections 3.3 and 4.7. |
| **Security** | Message content is private and untrusted; window rules enforced on the server; permission to reply; no bulk or unsolicited messaging. |
| **Depends on** | Accounts; messaging permissions and App Review. |
| **Priority** | P1 · Phase 8 |

**Platform note:** Instagram and Facebook Messenger first (24-hour window, user must write first). Later: Telegram (bot chats), WhatsApp Business (templates and fees), X DMs (paid, consent rules). Not available: LinkedIn, YouTube, Threads, Pinterest.

### 5.13 Automation Workflow Builder

| Field | Detail |
|---|---|
| **Purpose** | Let teams automate repeated reactions to events. |
| **Features** | Trigger → conditions → actions; triggers: comment received, message received, post published, post failed, schedule; actions: notify, assign, tag, archive, create AI reply draft, send approved template reply, create draft post; test run (dry run); run history; pause and resume; approval queue. |
| **User interactions** | Build a workflow in a step form; test it; activate it; review waiting approvals. |
| **Database** | `automation_workflows`, `automation_runs`, `ai_reply_suggestions`. |
| **Backend** | Engine in `features/automations/worker.ts`; cron `run-automations`. |
| **Frontend pages** | `/w/[slug]/automations`, `/automations/new`, `/automations/[workflowId]`. |
| **API** | Section 4.9. |
| **Security** | Admin-only management; human approval by default for public replies and messages; dedupe per event; loop protection; caps; audit. |
| **Depends on** | Comments, Inbox, AI Studio, Notifications. |
| **Priority** | P2 · Phase 10 |

### 5.14 Social Media Analytics

| Field | Detail |
|---|---|
| **Purpose** | Show how accounts and posts perform. |
| **Features** | Date range and account filters; KPI row; trend charts; platform comparison; top posts; per-post metrics; CSV export; "data not available" markers. |
| **User interactions** | Change filters; hover charts; open a post; export. |
| **Database** | `analytics_snapshots`; function `analytics_timeseries`. |
| **Backend** | Adapters' metrics methods; cron `sync-analytics`; export Route Handler. |
| **Frontend pages** | `/w/[slug]/analytics`. |
| **API** | Sections 3.5 and 4.10. |
| **Security** | Read for all roles; export restricted and audited; no platform calls during page render. |
| **Depends on** | Accounts, Publishing. |
| **Priority** | P1 · Phase 11 |

**Platform note:** metric names differ and change (for example Meta replaced `impressions` with `views`). The original metric names are kept in `raw_metrics`. Telegram has no analytics API. Reddit offers only score and comment count.

### 5.15 AI Performance Prediction

| Field | Detail |
|---|---|
| **Purpose** | Give an honest estimate of how a draft may perform and when to post. |
| **Features** | Expected impressions or views, likes, comments, engagement rate, each with a range; high-engagement probability; best-time heatmap; model quality panel (sample size, measured error, comparison with a naive baseline); "not enough data" state. |
| **User interactions** | Press "Predict" on a draft; read the heatmap; see how accurate past predictions were. |
| **Database** | `prediction_models`, `prediction_results`, `analytics_snapshots`. |
| **Backend** | `lib/prediction` (TypeScript); cron `train-predictions`. |
| **Frontend pages** | `/w/[slug]/predictions` (the "Predict" panel is on this page; a panel in the composer was planned and is not built). |
| **API** | Section 4.10. |
| **Security** | Uses only the workspace's own data; no fabricated accuracy; clearly labelled as an estimate. |
| **Depends on** | Analytics with at least 30 measured posts per account. |
| **Priority** | P2 · Phase 11 |

### 5.16 Notifications

| Field | Detail |
|---|---|
| **Purpose** | Tell the right person when something needs attention. |
| **Features** | In-app bell with unread count; notification list; live delivery; email for important types; per-user preferences; de-duplication. |
| **User interactions** | Click a notification to open the related item; mark read; change preferences. |
| **Database** | `notifications`, `profiles.notification_settings`. |
| **Backend** | `lib/notifications`; Realtime Broadcast trigger; mailer. |
| **Frontend pages** | Header bell; `/w/[slug]/notifications`; `/settings/notifications`. |
| **API** | Section 4.11. |
| **Security** | Users read only their own notifications; private Realtime channel; links are relative paths. |
| **Depends on** | Authentication, Workspace Management. |
| **Priority** | P0 (in-app, Phase 3) · P1 (email, Phase 7) |

### 5.17 Team Management

| Field | Detail |
|---|---|
| **Purpose** | Bring colleagues and clients into a workspace. |
| **Features** | Invite by email with a role; pending invitations; resend and revoke; accept invitation; change role; remove member; leave workspace; member limit by plan. |
| **User interactions** | Admin sends an invitation; invitee clicks the email link, signs in or registers, and joins. |
| **Database** | `workspace_members`, `workspace_invitations`; functions `accept_invitation`, `set_member_role`. |
| **Backend** | Server Actions in `features/team`; invitation email. |
| **Frontend pages** | `/w/[slug]/team`, `/invite/[token]`. |
| **API** | Section 4.3. |
| **Security** | Tokens stored hashed, single use, 7-day expiry; invitee email must match; only admins manage; owner cannot be removed. |
| **Depends on** | Workspace Management, Roles and Permissions, SMTP. |
| **Priority** | P0 · Phase 2 |

### 5.18 Roles and Permissions

| Field | Detail |
|---|---|
| **Purpose** | Control who can do what inside a workspace. |
| **Features** | Five fixed roles; one permission matrix; UI gating; server checks; database policies; approval workflow for contributors. |
| **User interactions** | Admin picks a role when inviting or editing a member; users see only what they can use. |
| **Database** | `workspace_members.role`; RLS helper functions in `private`. |
| **Backend** | `lib/dal/permissions.ts`; `requirePermission`. |
| **Frontend pages** | Role selector in `/team`; `PermissionGate` everywhere. |
| **API** | Used by every action. |
| **Security** | Three layers (UI, server, RLS); roles read from the database, not from stale token claims. |
| **Depends on** | Workspace Management. |
| **Priority** | P0 · Phases 2–3 |

### 5.19 Subscription-ready Architecture

| Field | Detail |
|---|---|
| **Purpose** | Make plans and limits real now so billing can be added without redesign. |
| **Features** | Plan catalogue; limits per plan; usage counters; limit checks before guarded actions; usage display; upgrade prompts; billing columns ready. |
| **User interactions** | See current plan and usage; see a clear message when a limit is reached. |
| **Database** | `subscription_plans`, `usage_counters`, billing columns on `workspaces`. |
| **Backend** | `assertWithinLimit()`; `increment_usage`. |
| **Frontend pages** | `/pricing`, `/w/[slug]/settings/billing`. |
| **API** | `LIMIT_REACHED` error across actions. |
| **Security** | Plan and billing fields writable only by the server. |
| **Depends on** | Workspace Management. |
| **Priority** | P1 (limits, Phase 3) · P2 (payment provider, after launch) |

### 5.20 Application Settings

| Field | Detail |
|---|---|
| **Purpose** | One place for workspace and personal configuration. |
| **Features** | Workspace details; default timezone; approval requirement; notification preferences; security (password, sessions, later MFA); billing view; audit log link; danger zone. |
| **User interactions** | Navigate the settings sub-menu; save forms. |
| **Database** | `workspaces.settings`, `profiles`. |
| **Backend** | Actions from the Profile and Workspace modules. |
| **Frontend pages** | `/w/[slug]/settings/*`. |
| **API** | Sections 4.2 and 4.3. |
| **Security** | Each settings page checks its own permission. |
| **Depends on** | Profile, Workspace Management. |
| **Priority** | P0 · Phases 2 and 5 |

### 5.21 Audit Logs

| Field | Detail |
|---|---|
| **Purpose** | A trustworthy record of who did what. |
| **Features** | Append-only log of security-relevant and data-changing actions; filters by person, action, entity, date; detail view; retention. |
| **User interactions** | Admin opens the audit log and filters it. |
| **Database** | `activity_logs` (immutable by trigger). |
| **Backend** | `logActivity()` called from actions and workers. |
| **Frontend pages** | `/w/[slug]/settings/audit-log`. |
| **API** | `listActivity` query. |
| **Security** | Only owner and admin read; nobody updates or deletes; no secrets or message bodies stored. |
| **Depends on** | Workspace Management. |
| **Priority** | P0 (writing, Phase 3) · P1 (viewer UI, Phase 5) |

## 6. Module dependency order

```
Authentication → Profile → Workspace → Team + Roles → (database security, notifications, audit, limits)
      → Social Accounts → Dashboard
      → Media Library → Composer → Scheduler → Publishing
      → Comments + Inbox → AI Studio → Automations
      → Analytics → Predictions
```

## 7. Requirement traceability

| Brief objective | Module(s) |
|---|---|
| Connect multiple social media platforms | 5.4 |
| Create and manage posts | 5.6 |
| Publish posts automatically | 5.10 |
| Schedule posts | 5.9 |
| Manage comments | 5.11 |
| Manage supported direct messages | 5.12 |
| Generate AI-powered captions and hashtags | 5.7 |
| Manage media files | 5.8 |
| Automate social media workflows | 5.13 |
| Analyze post performance, generate reports | 5.14 |
| Predict post engagement | 5.15 |
| Manage multiple users and workspaces | 5.3, 5.17, 5.18 |
| Scalable, secure, multi-tenant | 5.18, 5.19, 5.21 and `SECURITY_ARCHITECTURE.md` |
