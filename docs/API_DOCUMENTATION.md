# SocialFlow AI — API Documentation

> Part of the SocialFlow AI blueprint. Read `PROJECT_CREATION_BLUEPRINT.md` first.
> This file is the contract for every server entry point: Route Handlers, Server Actions, and database functions.
> It describes the interface **as built** (checked against the code on 2026-11-30). Update it in the same pull request as any change.
> The project has no `src/` directory: `app/`, `features/` and `lib/` are at the repository root.

## 1. Three kinds of server interface

| Kind | Called by | Where | Section |
|---|---|---|---|
| Route Handlers (HTTP) | Third parties: browsers on redirect, social platforms, cron | `app/api/**/route.ts`, `app/auth/**/route.ts` | 3 |
| Server Actions | Our own UI | `features/*/actions.ts` | 4 |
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

1. Session, membership and permission in one call: `authorizeAction(workspaceSlug, permission)` (`lib/dal/workspace.ts`).
   No session → `UNAUTHENTICATED`. Unknown workspace or not an active member → `NOT_FOUND` (same answer on purpose). Role lacks the permission → `FORBIDDEN`.
2. Rate limit check where listed → `RATE_LIMITED` (with `retryAfterSeconds`).
3. Parse input with the Zod schema → `VALIDATION`.
4. Plan limit check where listed → `LIMIT_REACHED`.
5. Do the work (database through the user-session client so RLS applies; admin client only in `worker.ts` files and `lib/**`).
6. `logActivity(...)` for audited actions.
7. `refresh()` or `revalidatePath(...)` for the affected route.
8. Return `{ ok: true, data }`.

As built, the order of steps 2 and 3 differs per feature: the accounts, team, media, posts and scheduler actions check the rate limit before the Zod schema; the comments, inbox, AI and prediction actions parse first and then check the rate limit. In both orders nothing is read or written before the permission check passed.

Workspace actions take one input object whose `workspaceSlug` field names the workspace. Exceptions: account-level actions (no workspace), the auth form actions (they take `FormData`, see 4.1) and `predictDraftAction(workspaceSlug, draft)`.

### 2.3 Route Handler conventions

- There is no shared JSON envelope. Each handler answers with the body its caller expects: cron routes `{ "accepted": true, "runId": "…" }`, webhooks `{ "received": true }`, health `{ "status": "ok" }`. Errors are `{ "error": "<short_code or sentence>" }`.
- Status codes in use: `200`, `202` (accepted, work continues), `302` (redirect flows), `400` (bad input), `401` (bad or missing signature, secret or session), `403`, `404`, `413` (webhook body too large), `429`, `500`, `503` (a webhook could not be stored; the platform should deliver again).
- `params` is a Promise and is awaited. Runtime is Node.js.
- Webhook routes read the raw body with `await request.text()`.

### 2.4 Pagination

Lists use keyset pagination.

```ts
type PageRequest = { cursor?: string; limit?: number };      // limit default 25, max 100 (config/limits.ts); the media library uses 24
type Page<T> = { items: T[]; nextCursor: string | null };
```

`cursor` is an opaque base64url string that encodes the sort value and ID of the last item.

## 3. Route Handlers

### 3.1 Authentication callbacks

| Method and path | Auth | Purpose | Result |
|---|---|---|---|
| `GET /auth/confirm?token_hash&type&next` | Single-use token | Target of every email link (sign-up confirmation, password recovery, invitation): `verifyOtp` | `302` to `next` (validated relative path, default `/workspaces`); a `recovery` link always goes to `/reset-password`; on any failure `/login?error=link_invalid` |
| `GET /auth/callback?code&next` | PKCE code | OAuth login: `exchangeCodeForSession(code)` | `302` to `next` or `/workspaces`; on error `/login?error=oauth_failed` |

### 3.2 Social account connection

Starting a connection is a Server Action (`startConnectAction`, section 4.4) which redirects the browser to the platform. The platform comes back to:

| Method and path | Auth | Purpose |
|---|---|---|
| `GET /api/social/[platform]/callback?code&state` (also `error` or `error_reason`) | Session cookie **and** single-use `state` | Finishes the OAuth flow |

Behaviour (`app/api/social/[platform]/callback/route.ts`):
1. `platform` must have an adapter and be listed in `ENABLED_PLATFORMS`, else `404 { "error": "not_found" }`.
2. No session → `302 /login?next=/workspaces`. The callback URL itself is not kept as `next`, because it carries a single-use code.
3. A query without `state`, or with neither `code` nor `error` → `302 /workspaces`.
4. Consume `state` (one atomic UPDATE on its SHA-256 hash). This happens before anything else is looked at, also when the person cancelled. Missing, expired, already used or for another platform → `302 /w/<slug>/accounts?error=state_invalid` when the same user started the flow, otherwise `302 /workspaces`. A state presented by another user is burned and the answer is `302 /workspaces`.
5. The workspace comes only from the consumed state row. The user must still be an active member (else `302 /workspaces`) and the role must hold `accounts.connect` (else `…/accounts?error=forbidden`).
6. Platform returned `error`, or no `code` → `…/accounts?error=cancelled` for `access_denied`, `user_denied`, `user_cancelled_login`, `user_cancelled_authorize`; otherwise `…/accounts?error=exchange_failed`.
7. Exchange the code and list connectable accounts through the adapter. A failure → `…/accounts?error=exchange_failed`. No connectable account → `…/accounts?error=no_accounts`.
8. More than one account came back → the token set is stored encrypted on the consumed `oauth_states` row (a fresh 10 minutes) and the answer is `302 /w/<slug>/accounts/select?state=<oauth_states row id>`. The id is the row id, not the OAuth state value. Nothing is saved until `completeAccountSelectionAction`.
9. One account → plan limit check, then save `social_accounts` + encrypted `social_account_credentials`, subscribe webhooks where the platform has a per-account call (Facebook, Instagram), write the audit log. Plan limit reached → `…/accounts?error=limit_reached`; any other failure → `…/accounts?error=save_failed`.
10. `302 /w/<slug>/accounts?connected=<platform>`.

Error redirects carry only a short code; details go to server logs. Every redirect has `Cache-Control: no-store` and `Referrer-Policy: no-referrer`.

No PKCE verifier is sent today: `PLATFORM_USES_PKCE` in `lib/social/registry.ts` is `false` for all four platforms (see `SOCIAL_API_INTEGRATIONS.md` section 6.4). The `code_verifier` plumbing exists and is unused.

Telegram is not built; there is no `connectTelegramBotAction`.

### 3.3 Webhooks

| Method and path | Auth | Purpose |
|---|---|---|
| `GET /api/webhooks/[platform]` | Per platform, see below | Subscription handshake |
| `POST /api/webhooks/[platform]` | Signature | Receive events |
| `POST /api/webhooks/meta/data-deletion` | Meta `signed_request` (HMAC-SHA256 with the Meta or the Instagram app secret) | Delete the user's Meta-sourced data; respond `{ "url": "<status page>", "confirmation_code": "<code>" }` |

`[platform]` must be an enabled platform whose adapter has `verifyWebhook` and `parseWebhook` (`facebook`, `instagram`, `linkedin`, `youtube`); anything else is `404`.

`GET` handshake per platform (a refused handshake is `403 Forbidden`):
- `facebook`, `instagram`: echo `hub.challenge` as plain text when `hub.mode=subscribe` and `hub.verify_token` equals `META_WEBHOOK_VERIFY_TOKEN` (constant-time comparison).
- `linkedin`: `?challengeCode=<code>` → `{ "challengeCode", "challengeResponse" }` where the response is HMAC-SHA256 of the code with the client secret. Only codes matching `^[A-Za-z0-9_-]{1,128}$` are signed.
- `youtube`: echo `hub.challenge` when `hub.topic` is the feed of a channel that is connected (`subscribe`) or no longer connected (`unsubscribe`).

`POST /api/webhooks/[platform]` behaviour:
1. Read raw body. Larger than 2,000,000 characters → `413`.
2. Verify the signature in the adapter (rules in `SECURITY_ARCHITECTURE.md` section 11). Failure → `401 { "error": "invalid_signature" }`, nothing stored.
3. Parse with the adapter's `parseWebhook` (unknown items are skipped, it never throws) and insert one `webhook_events` row per event, keyed by the event's dedupe key. A verified delivery with no event the app handles is stored once as `ignored`, without its content. Storing failed → `503 { "error": "temporarily_unavailable" }` so the platform delivers again.
4. Respond `200 { "received": true }`. A duplicate delivery stores nothing new and gets the same answer.
5. In `after()`, for each new row: upsert comments, conversations and messages → enqueue matching automations → mark the event `processed`, `ignored` (account not connected) or `failed`. Failed events are retried by `sync-engagement` after 5 minutes, 30 minutes, 2 hours and 6 hours, at most 5 attempts.

`POST /api/webhooks/meta/data-deletion`: body larger than 16 KB → `413`; no app secret configured → `503`; malformed or wrongly signed `signed_request` → `401 { "error": "invalid_signed_request" }`; deletion failed → `500 { "error": "deletion_failed" }` and no confirmation code. On success the `url` is `/data-deletion?code=<16 hex characters>`; that page only shows the code back.

Supported platforms at each tier are listed in `SOCIAL_API_INTEGRATIONS.md`.

### 3.4 Cron routes

All cron routes go through `handleCronRequest` (`lib/cron/run-job.ts`) and share this contract:

- **Auth:** `Authorization: Bearer <CRON_SECRET>`; otherwise `401 { "error": "unauthorized" }`.
- **Methods:** `POST` (Supabase Cron through `pg_net`) and `GET` (Vercel Cron).
- **Response:** `202 { "accepted": true, "runId": "<uuid>" }` at once; the work runs in `after()`.
- **Config:** `export const maxDuration = 300`.
- **Idempotent** and safe under overlapping calls.
- Each run writes a heartbeat row through `start_job_run` / `finish_job_run` (job name, started, finished, counters, a short error name).

These seven routes exist. Schedules are the Supabase Cron jobs of migration `20261129101100_cron_jobs.sql` (UTC):

| Path | Job name | Schedule | Work |
|---|---|---|---|
| `/api/cron/publish` | `publish-due-posts` | every minute (+ Vercel Cron `*/5 * * * *` in `vercel.json` as a safety net) | Claim due jobs, publish, record attempts, notify |
| `/api/cron/run-automations` | `run-automations` | every minute | Claim queued automation runs; evaluate time-based triggers |
| `/api/cron/sync-engagement` | `sync-engagement` | every 5 minutes | Retry stored webhook events; poll comments and Messenger / Instagram conversations; label sentiment of new comments; expire AI reply suggestions that can no longer be approved |
| `/api/cron/refresh-tokens` | `refresh-tokens` | hourly at minute 7 | Refresh tokens close to expiry; test-call non-expiring Facebook Page tokens weekly; set `expiring_soon` / `needs_reauth`; notify |
| `/api/cron/sync-analytics` | `sync-analytics` | hourly at minute 23 | Pull account metrics and post metrics (more often for recent posts) into `analytics_snapshots` |
| `/api/cron/train-predictions` | `train-predictions` | daily 03:00 UTC | Fill actual results, evaluate, retrain, promote models |
| `/api/cron/cleanup` | `cleanup` | daily 04:00 UTC | `run_retention_cleanup`; purge media soft-deleted more than 30 days ago; remove uploads abandoned for more than 24 hours. Hard-deleting workspaces 30 days after deletion is **not** done. |

Only `/api/cron/publish` is listed in `vercel.json`; the other six run from Supabase Cron only.

### 3.5 Other

| Method and path | Auth | Purpose |
|---|---|---|
| `GET /api/exports/analytics?workspace&from&to&accounts&format=csv` | Session + `analytics.export`; rate limited (5/hour per user) | Returns a CSV file as an attachment (`analytics-<slug>-<from>_<to>.csv`). Audited (`analytics.exported`). Errors are `{ "error": "<sentence>" }` with `401`, `404`, `403`, `400`, `429` (+ `Retry-After`) or `500`. |
| `GET /api/health` | None | `200 { "status": "ok" }` with `Cache-Control: no-store`. Does not touch the database. |

## 4. Server Actions

Notation: **Permission** refers to the matrix in `SECURITY_ARCHITECTURE.md`. "Audit" means an `activity_logs` entry is written. Input types are Zod schemas in the feature's `schemas.ts`.

Every workspace action also takes `workspaceSlug`; it is left out of the Input column. "Rate limit" names refer to `config/limits.ts`: `postWrite` 60/min per user, `aiGeneration` 20/min per user, `engagementReply` 30/min per user, `oauthConnectStart` 10/hour per user, `teamInvitation` 20/hour per workspace, `dataExport` 5/hour per user.

### 4.1 Auth (`features/auth/actions.ts`) — account-level

The form actions have the `useActionState` signature `(prevState, formData: FormData)`; the fields below are form fields. No CAPTCHA widget is built: `captchaToken` is an optional field that is passed through to Supabase Auth when present. Rate limiting of these actions is Supabase Auth's own; the app adds none.

| Action | Input | Result | Notes |
|---|---|---|---|
| `signUpAction` | `fullName`, `email`, `password`, `captchaToken?` | redirect to `/verify-email` | Same screen whether or not the address already has an account. `VALIDATION` for a weak password, `RATE_LIMITED`, `INTERNAL`. |
| `signInAction` | `email`, `password`, `captchaToken?`, `next?` | redirect to `next` (validated) or `/workspaces` | `UNAUTHENTICATED` with one generic message on any refusal. |
| `signInWithOAuthAction` | `provider`, `next?` (`FormData` only, no state argument) | redirect to provider | Only for providers listed in `NEXT_PUBLIC_AUTH_PROVIDERS`; otherwise redirect to `/login?error=oauth_failed`. |
| `requestPasswordResetAction` | `email`, `captchaToken?` | `void` | Always `ok`, whatever Supabase answered. |
| `resendVerificationAction` | `email` | `void` | Always `ok`. The interval between emails is Supabase Auth's setting. |
| `updatePasswordAction` | `password` | redirect to `/workspaces` | Requires a recovery or normal session. Ends the user's other sessions. Logged to the server log only; **not** written to `activity_logs`. |
| `signOutAction` | optional form field `scope=global` | redirect to `/login` | Default scope `local`. |

### 4.2 Profile and account settings — account-level

`features/profile/actions.ts`:

| Action | Input | Result |
|---|---|---|
| `updateProfileAction` | `fullName`, `timezone`, `theme` | `ProfileDto` (also sets the `theme` cookie) |
| `updateThemeAction` | `theme` | `void` (also sets the `theme` cookie) |

`features/settings/actions.ts`:

| Action | Input | Result | Notes |
|---|---|---|---|
| `updateNotificationSettingsAction` | `settings`: `{ inApp, email }` for each of `publishing`, `approvals`, `accounts`, `team`, `limits` (strict object) | `NotificationSettings` | Saved in `profiles.notification_settings`. |
| `changePasswordAction` | `password`, `confirmPassword` | `void` | The current session stays signed in; other sessions are ended. Audit (`auth.password_changed`, no workspace). |

Not built: `updateAvatarAction`, `deleteAccountAction`, a `locale` field on the profile.

### 4.3 Workspaces and team (`features/workspaces/actions.ts`, `features/team/actions.ts`)

| Action | Permission | Input | Result | Notes |
|---|---|---|---|---|
| `createWorkspaceAction` | signed in (the RPC also requires a verified email) | `name`, `slug?`, `timezone` | `{ slug }` | RPC `create_workspace`. Without `slug` the server suggests one from the name and retries up to 3 times when it is taken. Audit. |
| `updateWorkspaceAction` | `workspace.update` | `name`, `timezone`, `approvalRequired`, `logoPath?` (`null` removes it; must be inside the workspace's own folder) | `WorkspaceDto` | Audit when something changed. |
| `deleteWorkspaceAction` | `workspace.delete` | `confirmName` (the workspace **name**, compared on the server) | redirect to `/workspaces` | RPC `delete_workspace` (owner only, soft delete). Audit. |
| `completeOnboardingAction` | signed in | — | `void` | Sets `profiles.onboarding_completed_at`. Account-level. |
| `inviteMemberAction` | `team.invite` | `email`, `role` (never `owner`) | `{ invitation, emailSent, inviteUrl }` | Rate limit `teamInvitation`. Plan limit `members`. `CONFLICT` for an existing member or a pending invitation. `inviteUrl` is returned only when no email provider is configured. Audit. |
| `resendInvitationAction` | `team.invite` | `invitationId` | `{ emailSent, inviteUrl }` | New token and new 7-day expiry; the old link stops working. Counts towards `teamInvitation`. Audit. |
| `revokeInvitationAction` | `team.invite` | `invitationId` | `void` | Audit. |
| `acceptInvitationAction` | signed-in user with matching verified email | `token` | `{ slug }` | RPC `accept_invitation`. A malformed token gets the same `NOT_FOUND` as an unknown one. Audit (`member.joined`). |
| `changeMemberRoleAction` | `team.change_role` | `memberId`, `role` (never `owner`) | `void` | RPC `set_member_role`, which writes the audit entry itself. Not for the owner and not for yourself. Notifies the member. |
| `removeMemberAction` | `team.remove` | `memberId` | `void` | RPC `remove_member`. Not the owner, not yourself. Audit. |
| `leaveWorkspaceAction` | `workspace.read` (any member); the owner gets `CONFLICT` | — | redirect to `/workspaces` | Audit. |
| `transferOwnershipAction` | `workspace.transfer_ownership` | `memberId`, `confirm: true` | `void` | RPC `set_member_role(…, 'owner')`, which writes the audit entry. The caller becomes admin. Notifies the new owner. |

### 4.4 Social accounts (`features/accounts/actions.ts`)

| Action | Permission | Input | Result | Notes |
|---|---|---|---|---|
| `startConnectAction` | `accounts.connect` | `platform`, `reconnectAccountId?` | redirect to platform | Rate limit `oauthConnectStart`. Plan limit `social_accounts` (not for a reconnect of a live account). `NOT_SUPPORTED` when the platform is not enabled or its app id and secret are not set. Creates `oauth_states`. |
| `completeAccountSelectionAction` | `accounts.connect` | `stateId` (the `oauth_states` row id from the callback redirect), `externalAccountIds[]` (1–25) | `{ connected, platform }` | Saves the chosen Pages or channels. Plan limit checked again; on `LIMIT_REACHED` the list stays so fewer can be chosen. `NOT_FOUND` when the pending list expired (10 minutes). Audit per account. |
| `cancelAccountSelectionAction` | `accounts.connect` | `stateId` | `void` | Deletes the pending encrypted token set. |
| `disconnectAccountAction` | `accounts.disconnect` | `accountId` | `{ revokedAtPlatform }` | Revokes at the platform where an endpoint exists (YouTube only), unsubscribes Facebook Page webhooks, deletes credentials, marks the account `disconnected`, cancels its `pending` / `retry_wait` jobs. Audit. |
| `renameAccountAction` | `accounts.connect` | `accountId`, `displayName` | `void` | Local display name only. Audit. |

Not built: `connectTelegramBotAction`, `refreshAccountAction`.

### 4.5 Media (`features/media/actions.ts`)

Upload is a three-step flow so the file never passes through Vercel. The writing actions use rate limit `postWrite`.

| Action | Permission | Input | Result | Notes |
|---|---|---|---|---|
| `createUploadAction` | `media.upload` | `fileName`, `mimeType`, `sizeBytes`, `folder?` | `{ assetId, bucket, path, method, signedUploadToken }` | Validates type and size; plan limit `storage_bytes`; inserts `media_assets` with `status='uploading'`. `method` is `signed` or `resumable`; a resumable (TUS) upload is used above 6 MB with the user session, and its `signedUploadToken` is `null`. |
| *(browser uploads to Supabase Storage)* | | | | |
| `completeUploadAction` | `media.upload` | `assetId`, `width?`, `height?`, `durationMs?` | `MediaAssetDto` | Server reads the object's real size and type from Storage; a wrong type or a file over the plan limit is removed again. Sets `status='ready'`, updates `storage_bytes` usage. Audit. |
| `updateMediaAssetAction` | `media.upload` | `assetId`, `altText?`, `folder?`, `tags?` | `MediaAssetDto` | Contributors change only their own uploads (`media.delete_any` holders change any). Audit. |
| `deleteMediaAssetAction` | `media.delete_own` (others' files need `media.delete_any`) | `assetIds[]` (1–50) | `void` | Refused (`CONFLICT`) while any asset is used by a scheduled or publishing post; nothing is deleted then. Soft delete; the file is removed later by the cleanup job. Audit. |
| `listMediaPickerAction` | `workspace.read` | `filters?` (`search`, `kind`, `folder`, `tag`), `cursor?` | `Page<MediaAssetDto>` | A read for the composer's picker; preview URLs are signed for a short time. Not rate limited, not audited. |

Not built: `getSignedMediaUrlsAction` (signed preview URLs are part of `MediaAssetDto`).

### 4.6 Posts and scheduling (`features/posts/actions.ts`, `features/scheduler/actions.ts`)

All actions here except `validatePostAction` use rate limit `postWrite`.

| Action | Permission | Input | Result | Notes |
|---|---|---|---|---|
| `createPostAction` | `posts.create` | `title?`, `content`, `linkUrl?`, `campaignLabel?`, `variants[]` (`accountId`, `content?`, `platformOptions`), `media[]` (`assetId`, `position?`, `altText?`, `variantAccountId?`), `source?` (`manual` / `ai`), `aiGenerationId?` | `{ postId }` | Creates post, variants, media in one transaction (RPC `create_post_with_variants`). Status `draft`. The accounts are the `variants`; there is no separate `accountIds` field. Audit. |
| `updatePostAction` | `posts.edit_own` (others' posts and approved / scheduled posts need `posts.edit_any`) | `postId` + the draft fields, `expectedUpdatedAt?`, `autosave?` | `{ postId, status, updatedAt }` | Allowed in `draft`, `pending_approval`, `approved`, `scheduled`. A scheduled post must stay valid and its accounts cannot change. One transaction (RPC `update_post_with_variants`); a stale `expectedUpdatedAt` gives `CONFLICT`. `autosave` writes the audit entry only when the post was not changed in the last five minutes. |
| `validatePostAction` | `posts.create` | `content`, `linkUrl?`, `variants[]`, `media[]` (the editor's state, saved or not) | `PostValidationDto` (`postIssues`, `variants`, `hasErrors`) | Runs each adapter's `validatePost`. Read-only, not rate limited, not audited. |
| `submitForApprovalAction` | `posts.submit_for_approval` | `postId` | `void` | Only a `draft` that passes validation. Status → `pending_approval`; notifies owners, admins and editors. No time is requested at this step. Audit. |
| `approvePostAction` | `posts.approve` | `postId` | `void` | Status → `approved`; notifies the author. It never schedules: scheduling is a separate step. Audit. |
| `rejectPostAction` | `posts.approve` | `postId`, `reason` (1–500 characters) | `void` | RPC `reject_post`: status → `draft`, the reason is stored on the post until it is submitted again (shown on the post page to the author and to approvers); notifies the author. Audit. |
| `duplicatePostAction` | `posts.create` | `postId` | `{ postId }` | New draft; variants of disconnected accounts are left out. Audit. |
| `deletePostAction` | `posts.edit_own` to call it; without `posts.delete_any` only your own drafts can be deleted | `postId` | `void` | Soft delete; a scheduled post has its pending jobs cancelled first; refused (`CONFLICT`) while `publishing`. Does **not** delete the post from the platform. Audit. |
| `schedulePostAction` | `posts.schedule` | `postId`, `localDateTime` (`YYYY-MM-DDTHH:mm`), `timezone` | `ScheduledDto` (`postId`, `scheduledAt`, `timezone`, `offsetLabel`, `ambiguous`, `confirmation`) | Converts to UTC on the server; refuses the past, less than 2 minutes ahead and a local time skipped by a clock change; a local time that happens twice uses the first occurrence and reports `ambiguous`. The post must be `draft` or `approved`; in a workspace with `approval_required` a draft gets `FORBIDDEN`. Validation must pass; plan limit `scheduled_posts`; RPC `schedule_post`. Audit. |
| `reschedulePostAction` | `posts.schedule` | `postId`, `localDateTime`, `timezone` | `ScheduledDto` | Only a `scheduled` post whose jobs are all still waiting. RPC `reschedule_post`. Audit. |
| `cancelScheduledPostAction` | `posts.schedule` | `postId` | `void` | RPC `cancel_scheduled_post`: back to `draft` unless part of the post is already out. `CONFLICT` if a job is processing or nothing is waiting. Audit. |
| `publishNowAction` | `posts.publish` | `postId` | `{ postId }` | Same checks as scheduling, with the time "now", then starts the publisher for this post after the response. Returns before publishing finishes; the UI follows status over Realtime. Audit. |
| `retryVariantAction` | `posts.publish` | `variantId` | `void` | RPC `retry_post_variant`: only for `failed` variants. New job, new idempotency key, tried at once. Audit. |
| `resolveVerificationAction` | `posts.publish` | `variantId`, `resolution: 'published' \| 'retry'`, `externalPostUrl?` (https only) | `void` | RPC `resolve_variant_verification`, for `needs_verification`. Audit. |

Queries (`features/posts/queries.ts`, `features/scheduler/queries.ts`) take the workspace slug and check the permission themselves: `listPosts`, `countPostsByStatus`, `getPost`, `listPostAuthors`, `listComposerTargets`, `listCalendarPosts`, `listPublishingAttempts(workspaceSlug, postId)`, `getPublisherHealth`.

### 4.7 Comments and inbox (`features/comments/actions.ts`, `features/inbox/actions.ts`)

A reply, hide, delete or message goes to the platform first and is recorded only after the platform accepted it. A platform refusal becomes `PLATFORM_ERROR`, `RATE_LIMITED`, `NOT_SUPPORTED` or `CONFLICT` with a plain message.

| Action | Permission | Input | Result | Notes |
|---|---|---|---|---|
| `replyToCommentAction` | `engagement.reply` | `commentId`, `text` (1–2,000) | `CommentDto` | `NOT_SUPPORTED` when the account's capabilities or the adapter do not allow it. Rate limit `engagementReply`. Audit. |
| `hideCommentAction` | `engagement.hide` | `commentId`, `hidden` | `void` | Hides or shows again on the platform. Rate limit `engagementReply`. Audit. |
| `deleteCommentAction` | `engagement.hide` | `commentId` | `void` | Deletes on the platform (YouTube: rejects the comment). Rate limit `engagementReply`. Audit. |
| `setCommentStatusAction` | `engagement.reply` | `commentIds[]` (1–100), `status` (`read`, `new`, `archived`) | `void` | Local only. `replied` and `deleted` are never overwritten. |
| `assignCommentAction` | `engagement.assign` | `commentId`, `assigneeId \| null` (a member's user id) | `void` | The assignee must be an active member who can reply. Notifies the assignee. |
| `sendMessageAction` | `engagement.reply` | `conversationId`, `text` (1–2,000; the platform's own limit is checked too) | `MessageDto` | Text only; there is no attachment input. `CONFLICT` when the reply window is closed. Rate limit `engagementReply`. Audit. |
| `markConversationReadAction` | `engagement.read` | `conversationId` | `void` | Clears the shared unread count only for roles that hold `engagement.reply`; for a read-only role it succeeds without changing anything. |
| `assignConversationAction` | `engagement.assign` | `conversationId`, `assigneeId \| null` | `void` | Notifies the assignee. |
| `setConversationStatusAction` | `engagement.reply` | `conversationId`, `status` (`open`, `pending`, `closed`, `spam`) | `void` | Local only. |

Not built: `syncEngagementNowAction` (there is no manual refresh; the `sync-engagement` job runs every 5 minutes).

### 4.8 AI (`features/ai-studio/actions.ts`, `features/ai-replies/actions.ts`)

The generating actions go through `runAi` (`features/ai-studio/run-ai.ts`): `ai.use` (plus the extra permission listed) → Zod → rate limit `aiGeneration` → availability (`NOT_SUPPORTED` when AI is not configured) → server-side reads → atomic credit consumption (`LIMIT_REACHED` when exhausted) → provider call → `ai_generations` log. A failure after the credits were taken gives them back.

Every successful generation returns `GenerationMeta` next to its data: `generationId` (null only when the log row could not be written), `synthetic` (true for the fake provider), `usage` (`used`, `limit`, `remaining`, `periodStart`) and `dropped` (items the guardrails removed).

| Action | Extra permission | Input | Result (plus `GenerationMeta`) |
|---|---|---|---|
| `generateCaptionsAction` | — | `topic`, `tone`, `platform`, `length?`, `brandNotes?`, `count?` (1–5, default 3) | `captions: string[]` |
| `suggestHashtagsAction` | — | `text`, `platform`, `count?` (default 10) | `hashtags: { tag, reason }[]` |
| `rewriteContentAction` | — | `text`, `mode`, `platform?` | `text` |
| `repurposeContentAction` | — | `text`, `targetPlatforms[]` | `variants: { platform, text }[]`, `rejectedPlatforms[]` |
| `generateIdeasAction` | — | `topic`, `audience?`, `count?` (default 5), `useTopPosts?` | `ideas: { title, angle, format }[]`. Top post texts are read only when the role also holds `analytics.read`. |
| `generateCampaignAction` | `posts.create` | `goal`, `startDate`, `endDate`, `postsPerWeek` (1–7), `accountIds[]`, `brandNotes?` | `drafts: { date, theme, text }[]`, `accountIds`. A **plan**: it creates no post. |
| `suggestReplyAction` | `engagement.read` | `targetType: 'comment'` + `commentId`, or `targetType: 'message'` + `conversationId`; `tone?` | `{ suggestionId, text, synthetic, expiresAt }` — creates `ai_reply_suggestions` in `pending_approval`. Sends nothing. For a conversation, `CONFLICT` when the reply window is already closed. |

Actions that write, without calling the provider:

| Action | Permission | Input | Result | Notes |
|---|---|---|---|---|
| `createDraftFromAiAction` | `posts.create` and `ai.use` | `text`, `generationId?` | `{ postId }` | "Use in composer": one generated text becomes a draft post with no accounts. Rate limit `postWrite`. Audit. |
| `createCampaignDraftsAction` | `posts.create` and `ai.use` | `generationId`, `accountIds[]`, `drafts[]` (`date`, `theme`, `text`) | `{ generationId, drafts: { postId }[] }` | Step 2 of a campaign: one **draft** post per confirmed item. The date is kept in the title only; nothing is scheduled. Rate limit `postWrite`. Audit. |
| `approveSuggestionAction` | `engagement.approve_ai_reply` | `suggestionId`, `finalText?` | `{ status: 'sent' }` | The human approval. Moves the suggestion to `approved` with the reviewer's session, then sends through the adapter; it ends as `sent` or `failed`. An expired suggestion or a deleted comment gives `CONFLICT`. Rate limit `engagementReply`. Audit. |
| `rejectSuggestionAction` | `engagement.approve_ai_reply` | `suggestionId` | `void` | Closes a draft without sending. Rate limit `engagementReply`. Audit. |

There is no `reviewReplySuggestionAction`; it was split into the two actions above.

### 4.9 Automations (`features/automations/actions.ts`)

Inputs are strict objects (unknown fields are refused). `requires_approval` is never taken from the browser.

| Action | Permission | Input | Result | Notes |
|---|---|---|---|---|
| `createWorkflowAction` | `automations.manage` | `name`, `description?`, `definition` (trigger, conditions, actions; schema in `lib/automations/definition.ts`) | `{ workflowId }` | Saved as `draft` with `requires_approval = true`. Plan limit `automations`. Audit. |
| `updateWorkflowAction` | `automations.manage` | `workflowId`, `name?`, `description?`, `definition?` | `WorkflowDto` | A new definition bumps `definition_version`. For an active workflow the new steps must be possible on the targeted accounts (`NOT_SUPPORTED`); with auto-send on, a definition that is not eligible gives `CONFLICT`. Audit. |
| `deleteWorkflowAction` | `automations.manage` | `workflowId` | `void` | Audit. |
| `activateWorkflowAction` | `automations.manage` | `workflowId` | `void` | Re-validates against current account capabilities (`NOT_SUPPORTED` with a reason per step); refused while the workspace is over its plan limit. Audit. |
| `pauseWorkflowAction` | `automations.manage` | `workflowId` | `void` | `CONFLICT` for a workflow that was never activated. Audit. |
| `testWorkflowAction` | `automations.manage` | `workflowId`, `event`: `{ kind: 'sample', text?, sentiment?, platform?, accountId?, authorIsNew?, time? }` or `{ kind: 'recent', entityId }` | `DryRunResultDto` | Step-by-step dry run. Sends and changes nothing. |
| `enableAutoSendAction` | `automations.enable_auto_send` | `workflowId`, `dailyCap` (1–10,000), `acknowledgeRisk: true` | `void` | `NOT_SUPPORTED` when the definition or its accounts are not eligible. RPC `enable_workflow_auto_send`, which writes the audit entry. |
| `disableAutoSendAction` | `automations.enable_auto_send` | `workflowId` | `void` | RPC `disable_workflow_auto_send`, which writes the audit entry. |
| `listRunsAction` | `automations.manage` | `workflowId`, `cursor?` | `RunPageDto` | Next page of the run history. A read. |

There is no `setWorkflowStatusAction`; it was split into `activateWorkflowAction` and `pauseWorkflowAction`.

### 4.10 Analytics and predictions

Reads are queries that take the workspace slug: `getAnalyticsOverview(workspaceSlug, range, accountIds)`, `getPlatformComparison(…)`, `listTopPosts(workspaceSlug, range, accountIds, limit)`, `listAnalyticsAccounts` (all `analytics.read`); `getBestTimes(workspaceSlug, accountId)`, `getModelQuality(workspaceSlug, accountId)`, `getActiveModels`, `listRecentPredictions`, `listPredictionAccounts` (`features/predictions/queries.ts`).

| Action | Permission | Input | Result | Notes |
|---|---|---|---|---|
| `predictDraftAction(workspaceSlug, draft)` | `predictions.read` | `socialAccountId`, `text`, `mediaType`, `publishAt?` or `localDateTime?` (not both), `hasLink?`, `postVariantId?` | `{ status: 'ready', prediction }` or `{ status: 'insufficient_data', required, available }` | One account per call, from that account's active model only. Rate limit `aiGeneration` (shared with the AI tools). A successful estimate is stored in `prediction_results`. No fabricated values. Audit (`prediction.created`). |

Not built: `refreshAnalyticsAction` (there is no manual analytics sync; the `sync-analytics` job runs hourly).

### 4.11 Notifications (`features/notifications/actions.ts`)

Both actions need `workspace.read` and change only the caller's own rows. Not audited.

| Action | Input | Result |
|---|---|---|
| `markNotificationReadAction` | `notificationId` | `void` |
| `markAllNotificationsReadAction` | — | `void` |

Not built: `deleteNotificationAction`.

Audit log reads: `listActivityLogs(workspaceSlug, { actor?, action?, entity?, from?, to? }, cursor?)` in `features/audit/queries.ts` — permission `audit.read`.

## 5. Database functions (RPC)

The lists below are the functions in the `public` schema that have an `execute` grant in `supabase/migrations/*.sql`; they match `Functions` in `types/database.types.ts`.

Callable with the user session (`supabase.rpc`, granted to `authenticated`). They check the caller's role inside the function.

| Function | Arguments | Returns |
|---|---|---|
| `create_workspace` | `p_name text, p_slug text, p_timezone text` | workspace row |
| `accept_invitation` | `p_token text` | workspace slug |
| `set_member_role` | `p_member_id uuid, p_role text` | void (`p_role = 'owner'` transfers ownership; writes its own audit entry) |
| `remove_member` | `p_member_id uuid` | void |
| `delete_workspace` | `p_workspace_id uuid` | void (owner only, soft delete) |
| `get_workspace_members` | `p_workspace_id uuid` | rows: `member_id, user_id, role, status, joined_at, full_name, avatar_url, email` |
| `create_post_with_variants` | `p_workspace_id uuid, p_payload jsonb` | post id |
| `update_post_with_variants` | `p_post_id uuid, p_payload jsonb, p_expected_updated_at timestamptz default null` | timestamptz (the new `updated_at`) |
| `reject_post` | `p_post_id uuid, p_reason text` | void |
| `schedule_post` | `p_post_id uuid, p_scheduled_at timestamptz, p_timezone text` | void |
| `reschedule_post` | `p_post_id uuid, p_scheduled_at timestamptz, p_timezone text` | void |
| `cancel_scheduled_post` | `p_post_id uuid` | void |
| `retry_post_variant` | `p_variant_id uuid` | the new job id |
| `resolve_variant_verification` | `p_variant_id uuid, p_resolution text, p_external_post_url text default null` | void |
| `enable_workflow_auto_send` | `p_workflow_id uuid, p_daily_cap integer` | void (writes its own audit entry) |
| `disable_workflow_auto_send` | `p_workflow_id uuid` | void (writes its own audit entry) |
| `dashboard_summary` | `p_workspace_id uuid` | jsonb (counts for stat cards) |
| `analytics_timeseries` | `p_workspace_id uuid, p_from date, p_to date, p_account_ids uuid[]` | rows per day |
| `analytics_top_posts` | `p_workspace_id uuid, p_from date, p_to date, p_account_ids uuid[] default null, p_limit int default 10` | jsonb `{ published_count, unmeasured_count, posts[] }`, null for a non-member |
| `get_job_health` | `p_workspace_id uuid` | rows per cron job: `job_name, run_id, status, started_at, finished_at, last_succeeded_at, stats, error_message` |

The five scheduling functions (`schedule_post` … `resolve_variant_verification`) are also granted to `service_role`.

Service-role only (workers). Most of these are thin `public` wrappers around a function of the same name in the `private` schema:

| Function | Purpose |
|---|---|
| `claim_due_publish_jobs(p_batch_size, p_worker_id, p_lock_seconds)` | Atomic job claim |
| `complete_publish_job(p_job_id, p_external_post_id, p_external_post_url)` | Close job, update variant and post |
| `fail_publish_job(p_job_id, p_category, p_message, p_retry_at)` | Schedule retry or mark failed (returns `text`) |
| `continue_publish_job(p_job_id, p_platform_state, p_next_attempt_at)` | Save the resume state of a multi-step publish and run again later (not a failed attempt) |
| `mark_publish_job_needs_verification(p_job_id, p_message)` | Unknown outcome: stop, wait for verification |
| `release_publish_jobs(p_job_ids, p_worker_id)` | Give claimed jobs back untouched; returns the count |
| `fail_missed_publish_jobs(p_default_hours default)` | Fail pending jobs that are past the missed-window limit; returns the rows |
| `claim_automation_runs(p_batch_size, p_worker_id)` | Atomic run claim |
| `finish_automation_run(p_run_id, p_status, p_steps, p_error_message)` | Close an automation run with its step log |
| `start_job_run(p_job_name, p_run_id)` / `finish_job_run(p_run_id, p_status, p_stats, p_error_message)` | Cron heartbeat rows |
| `run_retention_cleanup()` | Database part of the daily cleanup; returns jsonb counters |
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
