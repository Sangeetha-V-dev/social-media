# SocialFlow AI — API Documentation

> Part of the SocialFlow AI blueprint. Read `PROJECT_CREATION_BLUEPRINT.md` first.
> This file is the contract for every server entry point: Route Handlers, Server Actions, and database functions.
> It describes the **planned** interface. Update it in the same pull request as any change.

## 1. Three kinds of server interface

| Kind | Called by | Where | Section |
|---|---|---|---|
| Route Handlers (HTTP) | Third parties: browsers on redirect, social platforms, cron | `src/app/api/**/route.ts`, `src/app/auth/**/route.ts` | 3 |
| Server Actions | Our own UI | `src/features/*/actions.ts` | 4 |
| Database functions (RPC) | Server Actions and workers | `supabase/migrations` | 5 |

There is **no public REST API** for customers in version 1. If one is added later it gets its own versioned namespace (`/api/v1`), API keys, and its own document.

## 2. Common conventions

### 2.1 Server Action result

Every Server Action returns this shape. Expected problems are returned, not thrown.

```ts
type ActionResult<T = void> =
  | { ok: true; data: T }
  | { ok: false; error: ActionError };

type ActionError = {
  code:
    | 'UNAUTHENTICATED'      // no valid session
    | 'FORBIDDEN'            // role lacks the permission
    | 'NOT_FOUND'            // entity missing or in another workspace (same answer on purpose)
    | 'VALIDATION'           // input failed the Zod schema
    | 'CONFLICT'             // state does not allow this action
    | 'LIMIT_REACHED'        // plan limit
    | 'RATE_LIMITED'         // too many requests
    | 'PLATFORM_ERROR'       // social platform refused
    | 'NOT_SUPPORTED'        // platform cannot do this
    | 'INTERNAL';            // unexpected; details only in server logs
  message: string;           // safe to show to the user
  fieldErrors?: Record<string, string[]>;   // for VALIDATION
  retryAfterSeconds?: number;               // for RATE_LIMITED
};
```

### 2.2 Steps every Server Action performs, in order

1. `getSession()` → `UNAUTHENTICATED` if missing.
2. `requireWorkspace(workspaceSlug)` → `NOT_FOUND` if the user is not an active member.
3. `requirePermission(ctx, permission)` → `FORBIDDEN`.
4. Rate limit check where listed → `RATE_LIMITED`.
5. Parse input with the Zod schema → `VALIDATION`.
6. Plan limit check where listed → `LIMIT_REACHED`.
7. Do the work (database through the user-session client so RLS applies; admin client only where the table is server-only).
8. `logActivity(...)` for audited actions.
9. `refresh()` or `revalidatePath(...)` for the affected route.
10. Return `{ ok: true, data }`.

Every action takes `workspaceSlug` as its first input unless marked "account-level".

### 2.3 Route Handler conventions

- JSON responses: `{ "ok": true, ... }` or `{ "ok": false, "error": { "code": "...", "message": "..." } }`.
- Status codes: `200`, `202` (accepted, work continues), `302` (redirect flows), `400` (bad input), `401` (bad or missing signature, secret or session), `403`, `404`, `405`, `429`, `500`.
- `params` is a Promise and is awaited. Runtime is Node.js.
- Webhook routes read the raw body with `await request.text()`.

### 2.4 Pagination

Lists use keyset pagination.

```ts
type PageRequest = { cursor?: string; limit?: number };      // limit default 25, max 100
type Page<T> = { items: T[]; nextCursor: string | null };
```

`cursor` is an opaque base64url string that encodes the sort value and ID of the last item.

## 3. Route Handlers

### 3.1 Authentication callbacks

| Method and path | Auth | Purpose | Result |
|---|---|---|---|
| `GET /auth/confirm?token_hash&type&next` | Single-use token | Confirms email sign-up and password recovery with `verifyOtp` | `302` to `next` (validated relative path) or to `/login?error=link_invalid` |
| `GET /auth/callback?code&next` | PKCE code | OAuth login: `exchangeCodeForSession(code)` | `302` to `next` or `/workspaces`; on error `/login?error=oauth_failed` |

### 3.2 Social account connection

Starting a connection is a Server Action (`startConnectAction`, section 4.4) which redirects the browser to the platform. The platform comes back to:

| Method and path | Auth | Purpose |
|---|---|---|
| `GET /api/social/[platform]/callback?code&state` (also `error`, `error_description`) | Session cookie **and** single-use `state` | Finishes the OAuth flow |

Behaviour:
1. `platform` must be an enabled platform, else `404`.
2. No session → `302 /login?next=…`.
3. Look up `state` by hash. Reject when missing, expired, already used, or created by another user → `302 /w/<slug>/accounts?error=state_invalid`.
4. Platform returned `error` (user cancelled) → `302 …/accounts?error=cancelled`.
5. Exchange the code (with the PKCE verifier), get a long-lived token where the platform offers one.
6. List connectable accounts.
   - One account → save it.
   - Several → store the token set encrypted in a short-lived pending record and `302 …/accounts/select?pending=<id>`.
7. Save `social_accounts` + encrypted `social_account_credentials`, write the audit log.
8. `302 /w/<slug>/accounts?connected=<platform>`.

Error redirects carry only a short code; details go to server logs.

Telegram has no OAuth; it uses `connectTelegramBotAction` (section 4.4).

### 3.3 Webhooks

| Method and path | Auth | Purpose |
|---|---|---|
| `GET /api/webhooks/[platform]` | Verify token | Subscription handshake (Meta: return `hub.challenge` when `hub.verify_token` matches; YouTube hub challenge) |
| `POST /api/webhooks/[platform]` | Signature | Receive events |
| `POST /api/webhooks/meta/data-deletion` | Meta `signed_request` (HMAC-SHA256 with the app secret) | Delete the user's Meta-sourced data; respond `{ "url": "<status page>", "confirmation_code": "<code>" }` |

`POST /api/webhooks/[platform]` behaviour:
1. Read raw body. Verify signature (rules in `SECURITY_ARCHITECTURE.md` section 11). Failure → `401`, nothing stored.
2. Insert into `webhook_events` with the dedupe key. A duplicate is acknowledged with `200` and skipped.
3. Respond `200` immediately.
4. In `after()`: the adapter's `parseWebhook` normalises events → upsert comments, conversations, messages → update unread counts → enqueue matching automations → mark the event `processed` (or `failed` for retry by `sync-engagement`).

Supported platforms at each tier are listed in `SOCIAL_API_INTEGRATIONS.md`.

### 3.4 Cron routes

All cron routes share this contract:

- **Auth:** `Authorization: Bearer <CRON_SECRET>`; otherwise `401`.
- **Methods:** `POST` (Supabase Cron through `pg_net`) and `GET` (Vercel Cron).
- **Response:** `202 { "ok": true, "runId": "<uuid>" }` at once; the work runs in `after()`.
- **Config:** `export const maxDuration = 300`.
- **Idempotent** and safe under overlapping calls.
- Each run writes a heartbeat row (job name, started, finished, counts, error).

| Path | Schedule | Work |
|---|---|---|
| `/api/cron/publish` | every minute (+ Vercel safety net every 5 min) | Claim due jobs, publish, record attempts, notify |
| `/api/cron/run-automations` | every minute | Claim queued automation runs; evaluate time-based triggers |
| `/api/cron/sync-engagement` | every 5 minutes | Poll comments and messages for platforms without webhooks; retry failed webhook events; run sentiment batch |
| `/api/cron/refresh-tokens` | hourly | Refresh tokens close to expiry; validate non-expiring tokens weekly; set `expiring_soon` / `needs_reauth`; notify |
| `/api/cron/sync-analytics` | hourly | Pull account metrics (daily) and post metrics (more often for recent posts) into `analytics_snapshots` |
| `/api/cron/train-predictions` | daily 03:00 UTC | Fill actual results, evaluate, retrain, promote models |
| `/api/cron/cleanup` | daily 04:00 UTC | Apply retention rules; expire invitations and AI suggestions |

### 3.5 Other

| Method and path | Auth | Purpose |
|---|---|---|
| `GET /api/exports/analytics?workspace&from&to&accounts&format=csv` | Session + `analytics.export`; rate limited (5/hour) | Streams a CSV file. Audited. |
| `GET /api/health` | None | `200 { "ok": true }`. Does not touch the database. |

## 4. Server Actions

Notation: **Permission** refers to the matrix in `SECURITY_ARCHITECTURE.md`. "Audit" means an `activity_logs` entry is written. Input types are Zod schemas in the feature's `schemas.ts`.

### 4.1 Auth (`features/auth/actions.ts`) — account-level

| Action | Input | Result | Notes |
|---|---|---|---|
| `signUpAction` | `email`, `password`, `fullName`, `captchaToken` | `void` | Always the same success message. Rate limited by Supabase and WAF. |
| `signInAction` | `email`, `password`, `captchaToken`, `next?` | redirect | Generic error on failure. |
| `signInWithOAuthAction` | `provider`, `next?` | redirect to provider | Only for providers listed in configuration. |
| `requestPasswordResetAction` | `email`, `captchaToken` | `void` | Always the same message. |
| `updatePasswordAction` | `password` | redirect | Requires a recovery or normal session. Audit. |
| `signOutAction` | `scope?: 'local' \| 'global'` | redirect | |
| `resendVerificationAction` | `email` | `void` | One email per 60 seconds. |

### 4.2 Profile (`features/profile/actions.ts`) — account-level

| Action | Input | Result |
|---|---|---|
| `updateProfileAction` | `fullName`, `timezone`, `locale` | `ProfileDto` |
| `updateAvatarAction` | `storagePath` (already uploaded to `avatars/<userId>/…`) | `ProfileDto` |
| `updateThemeAction` | `theme` | `void` (also sets the `theme` cookie) |
| `updateNotificationSettingsAction` | per-type switches | `void` |
| `deleteAccountAction` | `confirmEmail` | redirect. Refused while the user is the sole owner of a workspace. Audit. |

### 4.3 Workspaces and team

| Action | Permission | Input | Result | Notes |
|---|---|---|---|---|
| `createWorkspaceAction` | verified email | `name`, `slug`, `timezone` | `{ slug }` | RPC `create_workspace`. Audit. |
| `updateWorkspaceAction` | `workspace.update` | `name`, `timezone`, `logoPath`, `approvalRequired`, settings | `WorkspaceDto` | Audit. |
| `deleteWorkspaceAction` | `workspace.delete` | `confirmSlug` | redirect | Soft delete; disconnects accounts. Audit. |
| `transferOwnershipAction` | owner | `memberId` | `void` | Audit. |
| `inviteMemberAction` | `team.invite` | `email`, `role` | `InvitationDto` | Plan limit `max_members`. Rate limit 20/hour. Sends email. Audit. |
| `revokeInvitationAction` | `team.invite` | `invitationId` | `void` | Audit. |
| `resendInvitationAction` | `team.invite` | `invitationId` | `void` | New token, old one invalid. |
| `acceptInvitationAction` | signed-in user with matching email | `token` | `{ slug }` | RPC `accept_invitation`. Audit. |
| `changeMemberRoleAction` | `team.change_role` | `memberId`, `role` | `void` | Cannot change the owner. Audit. |
| `removeMemberAction` | `team.remove` | `memberId` | `void` | Audit. |
| `leaveWorkspaceAction` | any member except owner | — | redirect | Audit. |

### 4.4 Social accounts (`features/accounts/actions.ts`)

| Action | Permission | Input | Result | Notes |
|---|---|---|---|---|
| `startConnectAction` | `accounts.connect` | `platform` | redirect to platform | Plan limit `max_social_accounts`. Creates `oauth_states`. Rate limit 10/hour. |
| `confirmAccountSelectionAction` | `accounts.connect` | `pendingId`, `externalAccountIds[]` | `SocialAccountDto[]` | Saves the chosen Pages or channels. Audit. |
| `connectTelegramBotAction` | `accounts.connect` | `botToken`, `chatId` | `SocialAccountDto` | Validates with `getMe` / `getChat`, checks admin rights, sets the webhook with a random secret. The token is encrypted at once and never returned. Audit. |
| `disconnectAccountAction` | `accounts.disconnect` | `accountId` | `void` | Revokes at the platform when possible, deletes credentials, cancels that account's pending jobs. Audit. |
| `refreshAccountAction` | `accounts.connect` | `accountId` | `SocialAccountDto` | Re-validates the token and re-reads profile data. |

### 4.5 Media (`features/media/actions.ts`)

Upload is a three-step flow so the file never passes through Vercel:

| Action | Permission | Input | Result | Notes |
|---|---|---|---|---|
| `createUploadAction` | `media.upload` | `fileName`, `mimeType`, `sizeBytes` | `{ assetId, bucket, path, signedUploadToken }` | Validates type and size against plan and bucket limits; inserts `media_assets` with `status='uploading'`. Files above 6 MB use resumable (TUS) upload with the user session instead of a signed token. |
| *(browser uploads to Supabase Storage)* | | | | |
| `completeUploadAction` | `media.upload` | `assetId`, `width?`, `height?`, `durationMs?` | `MediaAssetDto` | Server reads the object's real size and type from Storage, sets `status='ready'`, updates `storage_bytes` usage. |
| `updateMediaAction` | `media.upload` | `assetId`, `altText`, `folder`, `tags` | `MediaAssetDto` | |
| `deleteMediaAction` | `media.delete` | `assetIds[]` | `void` | Refused (`CONFLICT`) while an asset is used by a scheduled post. Soft delete. Audit. |
| `getSignedMediaUrlsAction` | `workspace.read` | `assetIds[]` | `{ id, url }[]` | Short-lived signed URLs for previews. |

### 4.6 Posts and scheduling (`features/posts/actions.ts`, `features/scheduler/actions.ts`)

| Action | Permission | Input | Result | Notes |
|---|---|---|---|---|
| `createPostAction` | `posts.create` | `content`, `linkUrl?`, `title?`, `accountIds[]`, `variants[]` (`accountId`, `content?`, `platformOptions`), `media[]` (`assetId`, `position`, `altText?`, `variantAccountId?`) | `{ postId }` | Creates post, variants, media in one transaction (RPC). Status `draft`. Audit. |
| `updatePostAction` | `posts.edit_own` / `posts.edit_any` | `postId` + same fields, `expectedUpdatedAt?` | `SavedPostDto` | Allowed in `draft`, `pending_approval`, `approved`, `scheduled` (not while `publishing`). Editing a scheduled post re-validates it. Post, variants and media are saved in one transaction (RPC `update_post_with_variants`); a stale `expectedUpdatedAt` gives `CONFLICT`. Audit. |
| `validatePostAction` | `posts.create` | `postId` | `ValidationIssue[]` per variant | Runs each adapter's `validatePost`. Read-only. |
| `submitForApprovalAction` | `posts.create` | `postId`, `scheduledAt?`, `timezone?` | `void` | Status → `pending_approval`; notifies approvers. Audit. |
| `approvePostAction` | `posts.approve` | `postId` | `void` | Status → `approved`, or straight to `scheduled` when a time was requested. Audit. |
| `rejectPostAction` | `posts.approve` | `postId`, `reason` | `void` | RPC `reject_post`: status → `draft`, the reason is stored on the post until it is submitted again (shown on the post page to the author and to approvers); notifies the author. Audit. |
| `schedulePostAction` | `posts.schedule` | `postId`, `localDateTime`, `timezone` | `{ scheduledAt }` | Converts to UTC on the server; rejects past times and invalid local times; validation must pass; plan limit; RPC `schedule_post`. Audit. |
| `reschedulePostAction` | `posts.schedule` | `postId`, `localDateTime`, `timezone` | `{ scheduledAt }` | Only jobs still `pending`. Audit. |
| `cancelScheduleAction` | `posts.schedule` | `postId` | `void` | Back to `draft`. `CONFLICT` if already processing. Audit. |
| `publishNowAction` | `posts.publish` | `postId` | `{ postId }` | Same as scheduling for "now", then triggers the publisher for this post. Returns before publishing finishes; the UI follows status over Realtime. Audit. |
| `retryVariantAction` | `posts.publish` | `variantId` | `void` | Only for `failed` variants. New job, new idempotency key. Audit. |
| `resolveVerificationAction` | `posts.publish` | `variantId`, `resolution: 'published' \| 'retry'`, `externalPostUrl?` | `void` | For `needs_verification`. Audit. |
| `duplicatePostAction` | `posts.create` | `postId` | `{ postId }` | New draft. |
| `deletePostAction` | `posts.edit_own` / `posts.delete_any` | `postId` | `void` | Soft delete; cancels pending jobs. Does **not** delete the post from the platform. Audit. |

Queries (`queries.ts`): `listPosts(ctx, { status?, accountId?, authorId?, from?, to?, search?, cursor?, limit? })`, `getPostById`, `listCalendarPosts(ctx, { from, to, accountIds? })`, `getPublishingHistory(variantId)`.

### 4.7 Comments and inbox

| Action | Permission | Input | Result | Notes |
|---|---|---|---|---|
| `replyToCommentAction` | `engagement.reply` | `commentId`, `text` | `CommentDto` | `NOT_SUPPORTED` when the adapter lacks `replyToComment`. Rate limit 30/min. Audit. |
| `setCommentHiddenAction` | `engagement.reply` | `commentId`, `hidden` | `void` | Audit. |
| `deleteCommentAction` | `engagement.reply` | `commentId` | `void` | Deletes on the platform. Confirm dialog. Audit. |
| `updateCommentStatusAction` | `engagement.reply` | `commentIds[]`, `status` (`read`, `archived`) | `void` | Local only. |
| `assignCommentAction` | `engagement.reply` | `commentId`, `memberId \| null` | `void` | |
| `sendMessageAction` | `engagement.reply` | `conversationId`, `text`, `attachmentAssetId?` | `MessageDto` | `CONFLICT` when the reply window is closed. Audit. |
| `updateConversationAction` | `engagement.reply` | `conversationId`, `status?`, `assignedTo?` | `void` | |
| `markConversationReadAction` | `engagement.read` | `conversationId` | `void` | |
| `syncEngagementNowAction` | `engagement.reply` | `accountId` | `void` | Manual refresh; rate limited. |

### 4.8 AI (`features/ai-studio/actions.ts`)

All require `ai.use`, consume credits (`LIMIT_REACHED` when exhausted), are rate limited (20/min per user), and are logged in `ai_generations`.

| Action | Input | Result |
|---|---|---|
| `generateCaptionsAction` | `topic`, `tone`, `platform`, `length`, `brandNotes?`, `count` (1–5) | `{ generationId, captions: string[] }` |
| `suggestHashtagsAction` | `text`, `platform`, `count` | `{ generationId, hashtags: { tag, reason }[] }` |
| `rewriteContentAction` | `text`, `mode`, `platform?` | `{ generationId, text }` |
| `repurposeContentAction` | `text`, `targetPlatforms[]` | `{ generationId, variants: { platform, text }[] }` |
| `generateIdeasAction` | `topic`, `audience?`, `count`, `useTopPosts` | `{ generationId, ideas: { title, angle, format }[] }` |
| `generateCampaignAction` | `goal`, `startDate`, `endDate`, `accountIds[]`, `postsPerWeek` | `{ generationId, drafts: { postId }[] }` — creates **draft** posts only |
| `suggestReplyAction` | `targetType`, `commentId \| conversationId`, `tone?` | `{ suggestionId, text }` — creates `ai_reply_suggestions` in `pending_approval` |
| `reviewReplySuggestionAction` | `suggestionId`, `decision: 'approve' \| 'reject'`, `finalText?` | `void` — permission `engagement.approve_ai_reply`. Approve sends through the adapter. Audit. |

### 4.9 Automations (`features/automations/actions.ts`)

| Action | Permission | Input | Result | Notes |
|---|---|---|---|---|
| `createWorkflowAction` | `automations.manage` | `name`, `triggerType`, `triggerConfig`, `conditions`, `actions`, `requiresApproval` | `{ workflowId }` | Definition validated by schema. Plan limit. Audit. |
| `updateWorkflowAction` | `automations.manage` | `workflowId` + fields | `WorkflowDto` | Bumps `definition_version`. Audit. |
| `setWorkflowStatusAction` | `automations.manage` | `workflowId`, `status` (`active`, `paused`) | `void` | Activation re-validates against current account capabilities. Audit. |
| `enableAutoSendAction` | `automations.enable_auto_send` | `workflowId`, `dailyCap`, `acknowledgeRisk: true` | `void` | Refused for platforms whose policy does not allow it. Audit. |
| `deleteWorkflowAction` | `automations.manage` | `workflowId` | `void` | Audit. |
| `testWorkflowAction` | `automations.manage` | `workflowId`, sample event | step-by-step dry-run result | Sends nothing. |

### 4.10 Analytics and predictions

Reads are queries: `getOverview(ctx, range, accountIds)`, `getTimeSeries(...)`, `getPlatformComparison(...)`, `listTopPosts(...)`, `getBestTimes(ctx, accountId)`, `getModelQuality(ctx, accountId)`.

| Action | Permission | Input | Result | Notes |
|---|---|---|---|---|
| `predictPostAction` | `predictions.read` | `postId` | `PredictionDto[]` per variant, or `{ status: 'insufficient_data', required, available }` | Stores `prediction_results`. No fabricated values. |
| `refreshAnalyticsAction` | `analytics.read` | `accountId` | `void` | Manual sync; rate limited. |

### 4.11 Notifications and settings

| Action | Input | Result |
|---|---|---|
| `markNotificationReadAction` | `notificationId` | `void` |
| `markAllNotificationsReadAction` | — | `void` |
| `deleteNotificationAction` | `notificationId` | `void` |

Audit log reads: `listActivity(ctx, { actorId?, action?, entityType?, from?, to?, cursor? })` — permission `audit.read`.

## 5. Database functions (RPC)

Callable with the user session (`supabase.rpc`). They check the caller's role inside the function.

| Function | Arguments | Returns |
|---|---|---|
| `create_workspace` | `p_name text, p_slug text, p_timezone text` | workspace row |
| `accept_invitation` | `p_token text` | workspace slug |
| `set_member_role` | `p_member_id uuid, p_role text` | void |
| `create_post_with_variants` | `p_workspace_id uuid, p_payload jsonb` | post id |
| `schedule_post` | `p_post_id uuid, p_scheduled_at timestamptz, p_timezone text` | void |
| `reschedule_post` | `p_post_id uuid, p_scheduled_at timestamptz, p_timezone text` | void |
| `cancel_scheduled_post` | `p_post_id uuid` | void |
| `dashboard_summary` | `p_workspace_id uuid` | jsonb (counts for stat cards) |
| `analytics_timeseries` | `p_workspace_id uuid, p_from date, p_to date, p_account_ids uuid[]` | rows per day |
| `analytics_top_posts` | `p_workspace_id uuid, p_from date, p_to date, p_account_ids uuid[] default null, p_limit int default 10` | jsonb `{ published_count, unmeasured_count, posts[] }`, null for a non-member |
| `update_post_with_variants` | `p_post_id uuid, p_payload jsonb, p_expected_updated_at timestamptz default null` | timestamptz (the new `updated_at`) |
| `reject_post` | `p_post_id uuid, p_reason text` | void |

Service-role only (workers):

| Function | Purpose |
|---|---|
| `claim_due_publish_jobs(p_batch_size, p_worker_id, p_lock_seconds)` | Atomic job claim |
| `complete_publish_job(p_job_id, p_external_post_id, p_external_post_url)` | Close job, update variant and post |
| `fail_publish_job(p_job_id, p_category, p_message, p_retry_at)` | Schedule retry or mark failed |
| `claim_automation_runs(p_batch_size, p_worker_id)` | Atomic run claim |
| `increment_usage(p_workspace_id, p_metric, p_amount)` | Usage counter (negative amount = refund / release) |
| `consume_ai_credits(p_workspace_id, p_amount, p_limit default null)` | Atomic check-and-consume of AI credits; returns `{ allowed, used, limit, remaining }` |
| `ensure_conversation(p_workspace_id, p_social_account_id, p_external_conversation_id, p_participant_external_id, p_participant_name, p_participant_avatar_url)` | Atomic insert-or-get of an inbox conversation |
| `ingest_message(p_workspace_id, p_conversation_id, p_external_message_id, p_direction, p_message_type, p_platform_created_at, p_preview, p_body, p_attachments, p_reply_window_expires_at, p_sender_type, p_sent_by)` | Idempotent message insert with the conversation summary |
| `promote_prediction_model(p_model_id)` | Swap the active prediction model of an account in one transaction |
| `check_rate_limit(p_key, p_max, p_window_seconds)` | Rate limit decision |

## 6. Realtime channels

| Channel | Who may subscribe | Events |
|---|---|---|
| `user:<userId>:notifications` | That user | `notification.created` |
| `workspace:<workspaceId>:posts` | Members | `post.status_changed`, `variant.status_changed` |
| `workspace:<workspaceId>:inbox` | Members | `conversation.updated`, `message.created`, `comment.created` |

Channels are private. Authorization is by RLS on `realtime.messages`. Payloads carry IDs and status only; the UI re-reads details through a server query, so no sensitive data travels over the channel.

## 7. Versioning and change rules

- A Server Action's input schema is the contract. Removing or renaming a field is a breaking change for open browser tabs during a deploy; Vercel Skew Protection (Pro) keeps old clients on the old deployment for a limited time.
- Webhook and callback URLs are registered at the platforms. Do not rename them without updating every platform app.
- Database functions: add a new function or new optional argument rather than changing a signature in place.
