# SocialFlow AI — Database Schema

> Part of the SocialFlow AI blueprint. Read `PROJECT_CREATION_BLUEPRINT.md` first.
> Database: Supabase PostgreSQL (the local stack runs Postgres 17, `supabase/config.jsonc`). Research date: 2026-11-28. Brought in line with the built schema on 2026-11-30.
> **Status: built, local only.** The schema exists as 17 migration files in `supabase/migrations/` and is covered by the pgTAP suite in `supabase/tests/` (section 12). It has been applied to the local stack only (`npm run db:reset`). The hosted Supabase project has no schema applied yet. Where this file and a migration disagree, the migration is right.

## 1. Conventions

| Topic | Rule |
|---|---|
| Schemas | `public` = tables reachable through the Data API (always with RLS). `private` = helper functions and server-only tables; **not** in the exposed schemas list. |
| Names | `snake_case`, plural table names, singular column names. |
| Primary keys | `id uuid primary key default gen_random_uuid()` unless stated. |
| Tenant column | Every tenant table has `workspace_id uuid not null references workspaces(id) on delete cascade`, even child tables. This keeps RLS policies simple and fast (no joins). Two exceptions: `activity_logs.workspace_id` and `webhook_events.workspace_id` are nullable (account-level events; events not routed yet). |
| Same-workspace references | Parent tables that are referenced by tenant children (`social_accounts`, `media_assets`, `posts`, `post_variants`, `scheduled_posts`, `conversations`, `automation_workflows`) have `unique (workspace_id, id)`. Children reference them with a composite foreign key `(workspace_id, <parent>_id)`, so a row can never point at a parent of another workspace. |
| Timestamps | `created_at timestamptz not null default now()`, `updated_at timestamptz not null default now()` with a shared `set_updated_at()` trigger. Append-only tables (`activity_logs`, `ai_generations`, `post_media`, `publishing_attempts`) have only `created_at`. `rate_limit_counters`, `webhook_events` and `private.job_heartbeats` have neither. |
| Time zone | All instants are `timestamptz` (stored in UTC). The IANA zone name chosen by the user is stored next to it as `text` where it matters. |
| Status fields | `text` + `check` constraint (easier to extend in a migration than a Postgres enum). The allowed values are listed per table. |
| Soft delete | Only where users expect recovery or history: `workspaces`, `posts`, `media_assets` (`deleted_at`). Everything else is hard-deleted. |
| Money | Integer minor units (`*_cents`) plus `currency`. |
| JSON | `jsonb` only for flexible, non-relational data (platform options, raw metrics). Never for data that needs a foreign key or an RLS check. |
| Foreign keys | Every foreign key column gets an index. |
| RLS | Enabled on **every** table in `public` (and on `private.job_heartbeats`). A table with RLS enabled and no policy is closed to browsers by design. |
| Grants | Every table: `revoke all ... from anon, authenticated`, then grant `authenticated` only the operations and columns the policy matrix allows, and `grant all ... to service_role`. Nothing is granted to `anon`. |
| RPC errors | Every function raises with a stable code as the exception **message** (`UNAUTHENTICATED`, `FORBIDDEN`, `NOT_FOUND`, `VALIDATION`, `CONFLICT`, `LIMIT_REACHED`) and a short machine-readable reason as **detail** (for example `slug_taken`). SQLSTATEs: `28000`, `42501`, `P0002`, `22023`, `SF409`, `SF429`. A caller who is not a member gets `NOT_FOUND`, never `FORBIDDEN`, so the answer does not confirm that a row exists. |

## 2. Table overview

The 21 tables requested in the brief, plus 9 supporting tables that the research showed are needed.

| # | Table | Purpose |
|---|---|---|
| 1 | `profiles` | One row per auth user: name, avatar, timezone, theme |
| 2 | `subscription_plans` | Plan catalogue and limits |
| 3 | `workspaces` | Tenant. Owns all other data |
| 4 | `workspace_members` | User ↔ workspace with a role |
| 5 | `social_accounts` | Connected social accounts (public details only) |
| 6 | `social_account_credentials` | Encrypted tokens. Server-only |
| 7 | `media_assets` | Files in Supabase Storage |
| 8 | `posts` | One piece of content created by a user |
| 9 | `post_variants` | The post as it goes to one social account |
| 10 | `post_media` | Media attached to a post or a variant |
| 11 | `scheduled_posts` | Publishing job queue (one job per variant) |
| 12 | `publishing_attempts` | Log of every publishing try |
| 13 | `comments` | Unified comments from all platforms |
| 14 | `conversations` | Unified inbox threads |
| 15 | `messages` | Messages inside conversations |
| 16 | `automation_workflows` | Automation definitions |
| 17 | `automation_runs` | One execution of a workflow |
| 18 | `analytics_snapshots` | Daily metrics per account and per post |
| 19 | `prediction_results` | Stored predictions and later the real result |
| 20 | `notifications` | In-app notifications |
| 21 | `activity_logs` | Audit log (append-only) |
| + | `workspace_invitations` | Pending team invitations |
| + | `oauth_states` | Short-lived OAuth `state` and PKCE verifier. Server-only |
| + | `webhook_events` | Inbound webhook inbox for de-duplication. Server-only |
| + | `ai_generations` | Record of each AI call (usage, cost control, traceability) |
| + | `ai_reply_suggestions` | AI-written replies waiting for human approval |
| + | `prediction_models` | Trained model parameters and measured quality |
| + | `usage_counters` | Plan usage per workspace per period |
| + | `rate_limit_counters` | Fixed-window rate limiting without Redis. Server-only |
| + | `private.job_heartbeats` | Last runs of each scheduled job. Server-only, in the `private` schema |

## 3. Entity relationship diagram

```mermaid
erDiagram
    auth_users ||--|| profiles : "has"
    subscription_plans ||--o{ workspaces : "plan"
    profiles ||--o{ workspaces : "owns"
    workspaces ||--o{ workspace_members : "has"
    profiles ||--o{ workspace_members : "joins"
    workspaces ||--o{ workspace_invitations : "invites"
    workspaces ||--o{ social_accounts : "connects"
    social_accounts ||--|| social_account_credentials : "secured by"
    workspaces ||--o{ media_assets : "stores"
    workspaces ||--o{ posts : "owns"
    profiles ||--o{ posts : "writes"
    posts ||--o{ post_variants : "targets"
    social_accounts ||--o{ post_variants : "receives"
    posts ||--o{ post_media : "uses"
    post_variants |o--o{ post_media : "overrides"
    media_assets ||--o{ post_media : "attached as"
    post_variants ||--o{ scheduled_posts : "queued as"
    scheduled_posts ||--o{ publishing_attempts : "tried in"
    social_accounts ||--o{ comments : "receives"
    post_variants |o--o{ comments : "on"
    comments |o--o{ comments : "replies to"
    social_accounts ||--o{ conversations : "has"
    conversations ||--o{ messages : "contains"
    workspaces ||--o{ automation_workflows : "defines"
    automation_workflows ||--o{ automation_runs : "runs"
    workspaces ||--o{ ai_generations : "uses"
    comments |o--o{ ai_reply_suggestions : "draft for"
    conversations |o--o{ ai_reply_suggestions : "draft for"
    automation_runs |o--o{ ai_reply_suggestions : "creates"
    social_accounts ||--o{ analytics_snapshots : "measured by"
    post_variants |o--o{ analytics_snapshots : "measured by"
    social_accounts ||--o{ prediction_models : "trained for"
    prediction_models ||--o{ prediction_results : "produces"
    posts ||--o{ prediction_results : "predicted"
    profiles ||--o{ notifications : "receives"
    workspaces ||--o{ activity_logs : "records"
    workspaces ||--o{ usage_counters : "tracks"

    workspaces {
        uuid id PK
        text name
        text slug UK
        uuid owner_id FK
        uuid plan_id FK
        text timezone
        text subscription_status
    }
    workspace_members {
        uuid id PK
        uuid workspace_id FK
        uuid user_id FK
        text role
        text status
    }
    social_accounts {
        uuid id PK
        uuid workspace_id FK
        text platform
        text external_account_id
        text status
    }
    social_account_credentials {
        uuid social_account_id PK
        text access_token_ciphertext
        text refresh_token_ciphertext
        int key_version
    }
    posts {
        uuid id PK
        uuid workspace_id FK
        uuid author_id FK
        text content
        text status
        timestamptz scheduled_at
    }
    post_variants {
        uuid id PK
        uuid post_id FK
        uuid social_account_id FK
        text status
        text external_post_id
    }
    scheduled_posts {
        uuid id PK
        uuid post_variant_id FK
        timestamptz scheduled_at
        text status
        int attempt_count
        timestamptz next_attempt_at
        timestamptz lock_expires_at
    }
    publishing_attempts {
        uuid id PK
        uuid scheduled_post_id FK
        int attempt_number
        text status
        text error_category
    }
    analytics_snapshots {
        uuid id PK
        uuid social_account_id FK
        uuid post_variant_id FK
        date snapshot_date
        bigint views
        numeric engagement_rate
    }
```

## 4. Tables

Every table also has `created_at` and `updated_at` as described in section 1 unless the notes say "append-only". "FK" columns reference `id` of the named table. Unless a different rule is written, foreign keys use `on delete cascade` when the parent is the owner of the row and `on delete set null` when it is only a reference to a person. References from a tenant child to a tenant parent are composite (`workspace_id` + id, see section 1). Besides the indexes listed per table, every foreign key column has its own index (for example `invited_by`, `connected_by`, `approved_by`, `assigned_to`); these are not repeated below.

### 4.1 `profiles`

| Column | Type | Constraints / notes |
|---|---|---|
| `id` | uuid | PK. FK → `auth.users(id)` on delete cascade |
| `full_name` | text | |
| `avatar_url` | text | |
| `timezone` | text | not null default `'UTC'`. IANA name |
| `locale` | text | not null default `'en'` |
| `theme` | text | not null default `'system'`. check in (`light`, `dark`, `system`) |
| `default_workspace_id` | uuid | FK → `workspaces` on delete set null |
| `notification_settings` | jsonb | not null default `'{}'`. Per-type in-app / email switches |
| `onboarding_completed_at` | timestamptz | |

- A trigger on `auth.users` (`after insert`) creates the profile row. The function (`private.handle_new_user`) is `security definer`, lives in `private`, and has `set search_path = ''`. It takes `full_name` (or `name`) and `avatar_url` from the sign-up metadata.
- Email is **not** copied here; it is read from the auth claims. The team list gets emails through `get_workspace_members()`, and only for owners and admins.
- A user can read and update only the own row. The update grant covers every column above except `id`; `default_workspace_id` must be a workspace the user belongs to (policy check).
- `avatar_url`: the `avatars` bucket and its policies exist (section 6.5), but no application code uploads to it yet.

### 4.2 `subscription_plans`

| Column | Type | Constraints / notes |
|---|---|---|
| `id` | uuid | PK |
| `code` | text | not null, **unique** (`free`, `pro`, `business`) |
| `name` | text | not null |
| `description` | text | |
| `price_monthly_cents` | integer | not null default 0 |
| `price_yearly_cents` | integer | not null default 0 |
| `currency` | text | not null default `'USD'` |
| `limits` | jsonb | not null. Keys: `max_social_accounts`, `max_members`, `max_scheduled_posts_per_month`, `ai_credits_per_month`, `storage_mb`, `max_automations` |
| `features` | jsonb | not null default `'{}'`. Boolean flags such as `approvals`, `predictions`, `inbox` |
| `billing_price_ids` | jsonb | Provider price IDs, filled when billing is added |
| `is_active` | boolean | not null default true |
| `sort_order` | integer | not null default 0 |

The three plans (`free`, `pro`, `business`) are inserted by the `profiles_and_plans` migration itself (`on conflict (code) do nothing`); `supabase/seed.sql` repeats the same rows for the local stack. The limits and prices in the migration are placeholders until pricing is decided; a `null` limit means "no limit". Read-only for all users (`is_active` rows only).

### 4.3 `workspaces`

| Column | Type | Constraints / notes |
|---|---|---|
| `id` | uuid | PK |
| `name` | text | not null, length 2–80 |
| `slug` | text | not null, **unique**, lower-case, `^[a-z0-9-]{3,40}$` |
| `logo_path` | text | Storage path |
| `timezone` | text | not null default `'UTC'`. Default zone for scheduling |
| `owner_id` | uuid | not null. FK → `profiles` on delete restrict |
| `plan_id` | uuid | not null. FK → `subscription_plans` on delete restrict |
| `subscription_status` | text | not null default `'none'`. check in (`none`, `trialing`, `active`, `past_due`, `canceled`) |
| `billing_customer_id` | text | Filled when billing is added |
| `billing_subscription_id` | text | |
| `current_period_end` | timestamptz | |
| `approval_required` | boolean | not null default false. When true, contributors' posts need approval |
| `settings` | jsonb | not null default `'{}'` |
| `deleted_at` | timestamptz | Soft delete |

Indexes: `owner_id`, `plan_id`, partial (`deleted_at`) where `deleted_at is not null`.
Creation happens only through the function `create_workspace(name, slug, timezone)`, which inserts the workspace and the owner membership in one transaction. Deletion happens only through `delete_workspace()` (soft delete). With a user session owners and admins can update `name`, `logo_path`, `timezone`, `approval_required` and `settings`; the billing columns, `slug`, `owner_id` and `plan_id` are not in the update grant.
`settings.missed_window_hours` (1 to 4 digits) is read by `fail_missed_publish_jobs()`.

### 4.4 `workspace_members`

| Column | Type | Constraints / notes |
|---|---|---|
| `id` | uuid | PK |
| `workspace_id` | uuid | not null. FK → `workspaces` |
| `user_id` | uuid | not null. FK → `profiles` on delete cascade |
| `role` | text | not null. check in (`owner`, `admin`, `editor`, `contributor`, `viewer`) |
| `status` | text | not null default `'active'`. check in (`active`, `suspended`) |
| `invited_by` | uuid | FK → `profiles` on delete set null |
| `joined_at` | timestamptz | not null default now() |

Unique: (`workspace_id`, `user_id`). Indexes: `user_id`, (`workspace_id`, `role`).
A partial unique index guarantees exactly one owner: `unique (workspace_id) where role = 'owner'`.

### 4.5 `workspace_invitations` (supporting)

| Column | Type | Constraints / notes |
|---|---|---|
| `id` | uuid | PK |
| `workspace_id` | uuid | not null. FK → `workspaces` |
| `email` | text | not null, stored lower-case (check: `email = lower(email)` and contains `@`) |
| `role` | text | not null. check in (`admin`, `editor`, `contributor`, `viewer`) |
| `token_hash` | text | not null, **unique**. Lower-case hex SHA-256 of the invitation token. The raw token exists only in the email link |
| `invited_by` | uuid | FK → `profiles` on delete set null |
| `status` | text | not null default `'pending'`. check in (`pending`, `accepted`, `revoked`, `expired`) |
| `expires_at` | timestamptz | not null default `now() + 7 days` |
| `accepted_at` | timestamptz | |

Unique: (`workspace_id`, `email`) where `status = 'pending'`. Index: (`expires_at`) where `status = 'pending'`.
With a user session an owner or admin can set `status` only to `pending` or `revoked` (policy check); `accepted` is set by `accept_invitation()` and `expired` by the cleanup job.

### 4.6 `social_accounts`

| Column | Type | Constraints / notes |
|---|---|---|
| `id` | uuid | PK |
| `workspace_id` | uuid | not null. FK → `workspaces` |
| `platform` | text | not null. check in (`instagram`, `facebook`, `linkedin`, `youtube`, `x`, `threads`, `pinterest`, `whatsapp`, `telegram`, `reddit`) |
| `account_type` | text | not null. check in (`page`, `business`, `creator`, `profile`, `organization`, `channel`, `bot`, `phone_number`, `user`) |
| `external_account_id` | text | not null. The platform's ID |
| `display_name` | text | not null |
| `username` | text | |
| `avatar_url` | text | |
| `profile_url` | text | |
| `status` | text | not null default `'active'`. check in (`active`, `expiring_soon`, `needs_reauth`, `disconnected`, `error`) |
| `granted_scopes` | text[] | not null default `'{}'` |
| `capabilities` | jsonb | not null default `'{}'`. What this connection can really do, derived from platform + granted scopes |
| `metadata` | jsonb | not null default `'{}'`. Non-secret platform data (linked Page ID, channel title…) |
| `token_expires_at` | timestamptz | Copy of the expiry for the UI. Not secret |
| `connected_by` | uuid | FK → `profiles` on delete set null |
| `last_synced_at` | timestamptz | Last successful sync, shown as "last synced" |
| `engagement_synced_at` | timestamptz | Last successful engagement poll (comments, inbox) |
| `engagement_sync_attempted_at` | timestamptz | Last engagement poll, failed or not. The sync job visits accounts by this column, oldest first, so a failing account does not stay at the front |
| `last_error` | text | Short, user-safe message |

Unique: (`workspace_id`, `platform`, `external_account_id`), (`workspace_id`, `id`). Indexes: (`workspace_id`, `status`), (`status`, `token_expires_at`), (`platform`, `external_account_id`) for webhook routing, (`engagement_sync_attempted_at` nulls first, `id`).
**No token columns here.** This table is safe to read from the browser.
The `platform` check lists all ten planned platforms; adapters exist for `facebook`, `instagram`, `linkedin` and `youtube` only.

### 4.7 `social_account_credentials`

| Column | Type | Constraints / notes |
|---|---|---|
| `social_account_id` | uuid | PK. Composite FK (`workspace_id`, `social_account_id`) → `social_accounts` on delete cascade |
| `workspace_id` | uuid | not null. FK → `workspaces` |
| `access_token_ciphertext` | text | not null. `v<key_version>.<iv>.<auth_tag>.<ciphertext>` (base64url parts); a check constraint enforces this shape |
| `refresh_token_ciphertext` | text | Same format, same check |
| `token_type` | text | For example `bearer`, `page`, `bot` |
| `key_version` | integer | not null, > 0. Which encryption key was used |
| `access_token_expires_at` | timestamptz | |
| `refresh_token_expires_at` | timestamptz | |
| `last_refreshed_at` | timestamptz | |
| `refresh_failure_count` | integer | not null default 0 |
| `refresh_locked_until` | timestamptz | Prevents two workers refreshing at once |

RLS enabled, **no policies**, and `revoke all on table ... from anon, authenticated`. Only server code using the secret key can read it. See section 7.

### 4.8 `oauth_states` (supporting, server-only)

| Column | Type | Constraints / notes |
|---|---|---|
| `id` | uuid | PK |
| `state_hash` | text | not null, **unique**. SHA-256 of the `state` value |
| `workspace_id` | uuid | not null. FK → `workspaces` |
| `user_id` | uuid | not null. FK → `profiles` on delete cascade |
| `platform` | text | not null |
| `code_verifier_ciphertext` | text | PKCE verifier, encrypted with the state row id as additional authenticated data. **Always null today:** none of the four built platforms uses PKCE in its server-side web flow (`PLATFORM_USES_PKCE` in `lib/social/registry.ts`) |
| `redirect_to` | text | Relative path only (check: starts with one `/`, not `//`) |
| `pending_payload_ciphertext` | text | Encrypted token set, held only while the user picks which Pages or channels to add |
| `expires_at` | timestamptz | not null default `now() + 10 minutes`. Saving a pending selection moves it forward by another 10 minutes |
| `consumed_at` | timestamptz | Single use: consuming is one atomic `update ... where consumed_at is null and expires_at > now()` |

RLS enabled, no policies. Indexes: `workspace_id`, `user_id`, `expires_at`. Rows are removed by the cleanup job one day after `expires_at`, never before it.

### 4.9 `media_assets`

| Column | Type | Constraints / notes |
|---|---|---|
| `id` | uuid | PK |
| `workspace_id` | uuid | not null. FK → `workspaces` |
| `uploaded_by` | uuid | FK → `profiles` on delete set null |
| `bucket` | text | not null default `'media'` |
| `storage_path` | text | not null, **unique**. `<workspace_id>/<asset_id>/<file_name>` |
| `file_name` | text | not null |
| `mime_type` | text | not null |
| `kind` | text | not null. check in (`image`, `video`, `gif`, `document`) |
| `size_bytes` | bigint | not null |
| `width` | integer | |
| `height` | integer | |
| `duration_ms` | integer | Video only |
| `alt_text` | text | |
| `folder` | text | not null default `'/'` |
| `tags` | text[] | not null default `'{}'` |
| `checksum_sha256` | text | For duplicate detection |
| `status` | text | not null default `'uploading'`. check in (`uploading`, `ready`, `failed`) |
| `deleted_at` | timestamptz | Soft delete; the file is removed by the cleanup job after 30 days |

Checks: `size_bytes >= 0`; `storage_path` must start with the row's own `workspace_id` + `/`.
Unique: (`workspace_id`, `id`). Indexes: (`workspace_id`, `created_at desc`) where `deleted_at is null`; GIN on `tags`; (`workspace_id`, `checksum_sha256`); partial (`deleted_at`) where `deleted_at is not null`.
With a user session `bucket`, `storage_path`, `workspace_id` and `uploaded_by` cannot be changed after insert (not in the update grant), and `status` cannot be set on insert.

### 4.10 `posts`

| Column | Type | Constraints / notes |
|---|---|---|
| `id` | uuid | PK |
| `workspace_id` | uuid | not null. FK → `workspaces` |
| `author_id` | uuid | FK → `profiles` on delete set null |
| `title` | text | Internal label, optional |
| `content` | text | not null default `''`. Base text for all variants |
| `link_url` | text | |
| `status` | text | not null default `'draft'`. check in (`draft`, `pending_approval`, `approved`, `scheduled`, `publishing`, `published`, `partially_published`, `failed`, `cancelled`) |
| `scheduled_at` | timestamptz | Planned time (UTC) |
| `timezone` | text | IANA zone the user chose when scheduling |
| `source` | text | not null default `'manual'`. check in (`manual`, `ai`, `automation`) |
| `ai_generation_id` | uuid | FK → `ai_generations` on delete set null |
| `campaign_label` | text | Free label to group posts |
| `approved_by` | uuid | FK → `profiles` on delete set null |
| `approved_at` | timestamptz | |
| `rejection_reason` | text | Why an approver sent the post back. Max 500 characters. Written only by `reject_post()`; cleared by the status guard when the post leaves `draft` (submitted again, approved, scheduled) |
| `rejected_by` | uuid | FK → `profiles` on delete set null |
| `rejected_at` | timestamptz | |
| `published_at` | timestamptz | When the last variant finished |
| `deleted_at` | timestamptz | Soft delete |

Unique: (`workspace_id`, `id`). Indexes: (`workspace_id`, `status`, `scheduled_at`), (`workspace_id`, `created_at desc`), `author_id`, `rejected_by`.
The rejection columns are not in the update grant of `authenticated`. Every member can read them through RLS like the rest of the post; the app shows the reason only to the author and to members who may approve posts.
Column grants for a user session: insert without `status` (a new row is always a draft); update of `title`, `content`, `link_url`, `campaign_label`, `status`, `scheduled_at`, `timezone`, `deleted_at` only. `approved_*`, `published_at` and the rejection columns are never writable with a user session.
Status guard (trigger `posts_guard_status`): with a user session `status` may only move `draft` → `pending_approval`, `pending_approval` → `draft`, `draft` / `pending_approval` → `approved` (publishers; the trigger fills `approved_by` / `approved_at`) and `approved` → `draft` (publishers; clears the approval). Every other status is set by the scheduling functions and the worker functions. For every caller, leaving `draft` clears the rejection columns.
From the publishing flow on, `posts.status` is a **summary** computed from its variants by the function `private.recompute_post_status(post_id)` (called by the scheduling and worker functions), never set directly by the browser.
`ai_generation_id` must point at a generation of the same workspace (trigger `posts_check_ai_generation`).

### 4.11 `post_variants`

One row per (post, social account). Holds the platform-specific version and the publishing result.

| Column | Type | Constraints / notes |
|---|---|---|
| `id` | uuid | PK |
| `workspace_id` | uuid | not null. FK → `workspaces` |
| `post_id` | uuid | not null. FK → `posts` |
| `social_account_id` | uuid | not null. FK → `social_accounts` on delete **no action** (disconnecting keeps history: the account row is kept with status `disconnected` and cannot be deleted while a variant points at it). Built as `no action` instead of `restrict` so that hard-deleting a whole workspace can still cascade through both tables |
| `platform` | text | not null. Copied from the account by the trigger `post_variants_set_platform`, which also refuses an account of another workspace |
| `content` | text | Null = use `posts.content` |
| `platform_options` | jsonb | not null default `'{}'`. Validated by a per-platform schema: YouTube `title`/`privacyStatus`, Pinterest `board_id`, Instagram `media_type`, Reddit `subreddit`… |
| `status` | text | not null default `'pending'`. check in (`pending`, `scheduled`, `publishing`, `published`, `failed`, `cancelled`, `needs_verification`) |
| `external_post_id` | text | Set after success |
| `external_post_url` | text | |
| `published_at` | timestamptz | |
| `error_code` | text | Last failure, user-safe |
| `error_message` | text | |

Unique: (`post_id`, `social_account_id`), (`workspace_id`, `id`). Indexes: (`workspace_id`, `status`), `post_id`, `social_account_id`, (`social_account_id`, `external_post_id`), partial (`workspace_id`, `published_at desc`) where `status = 'published'`.
With a user session only `content` and `platform_options` can be updated; `status`, the external ids and the error columns are written by the server.

### 4.12 `post_media`

| Column | Type | Constraints / notes |
|---|---|---|
| `id` | uuid | PK |
| `workspace_id` | uuid | not null. FK → `workspaces` |
| `post_id` | uuid | not null. FK → `posts` |
| `post_variant_id` | uuid | FK → `post_variants`. Null = applies to all variants |
| `media_asset_id` | uuid | not null. FK → `media_assets` on delete **no action** (a used asset cannot be deleted; `no action` for the same reason as in `post_variants`) |
| `position` | integer | not null default 0, >= 0 |
| `alt_text` | text | Override for this use |

Unique index: (`post_id`, `post_variant_id`, `position`) with `nulls not distinct`. Index: `media_asset_id`. Append-only style (`created_at` only).

### 4.13 `scheduled_posts`

The publishing job queue. One active job per variant.

| Column | Type | Constraints / notes |
|---|---|---|
| `id` | uuid | PK |
| `workspace_id` | uuid | not null. FK → `workspaces` |
| `post_id` | uuid | not null. FK → `posts` |
| `post_variant_id` | uuid | not null. FK → `post_variants` |
| `social_account_id` | uuid | not null. FK → `social_accounts` |
| `scheduled_at` | timestamptz | not null. When to publish (UTC) |
| `timezone` | text | not null. IANA zone at scheduling time (for display and audit) |
| `status` | text | not null default `'pending'`. check in (`pending`, `processing`, `retry_wait`, `completed`, `failed`, `cancelled`, `needs_verification`) |
| `attempt_count` | integer | not null default 0 |
| `max_attempts` | integer | not null default 5 |
| `next_attempt_at` | timestamptz | not null. Equals `scheduled_at` at creation |
| `locked_by` | text | Worker run ID |
| `locked_at` | timestamptz | |
| `lock_expires_at` | timestamptz | A stuck `processing` job is reclaimed after this time |
| `idempotency_key` | uuid | not null default `gen_random_uuid()`, **unique** |
| `platform_state` | jsonb | Resume data for multi-step publishing (container ID, upload session URL, bytes sent) |
| `last_error_category` | text | No check constraint. The worker functions write the `publishing_attempts.error_category` values, plus `missed_window` from `fail_missed_publish_jobs()` |
| `last_error_message` | text | Cut to 1,000 characters by the worker functions |
| `completed_at` | timestamptz | |
| `created_by` | uuid | FK → `profiles` on delete set null |

Read-only with a user session (select grant only). Unique: (`workspace_id`, `id`).

Indexes:
- **Due-job index:** `(next_attempt_at) where status in ('pending', 'retry_wait')`
- **Stuck-job index:** `(lock_expires_at) where status = 'processing'`
- **One active job per variant:** `unique (post_variant_id) where status in ('pending', 'processing', 'retry_wait', 'needs_verification')`
- (`workspace_id`, `scheduled_at`) for the calendar; `post_id`; `post_variant_id`; `social_account_id`.

### 4.14 `publishing_attempts`

Append-only log. Never updated after `finished_at` is set: the trigger `publishing_attempts_no_update_after_finish` rejects such an update for every role (`PUBLISHING_ATTEMPT_FINISHED`).

| Column | Type | Constraints / notes |
|---|---|---|
| `id` | uuid | PK |
| `workspace_id` | uuid | not null. FK → `workspaces` |
| `scheduled_post_id` | uuid | not null. FK → `scheduled_posts` |
| `post_variant_id` | uuid | not null. FK → `post_variants` |
| `social_account_id` | uuid | not null. FK → `social_accounts` |
| `attempt_number` | integer | not null |
| `trigger` | text | not null. check in (`cron`, `publish_now`, `manual_retry`) |
| `status` | text | not null default `'started'`. check in (`started`, `succeeded`, `continued`, `failed_retryable`, `failed_permanent`, `unknown`) |
| `started_at` | timestamptz | not null default now() |
| `finished_at` | timestamptz | |
| `duration_ms` | integer | |
| `http_status` | integer | |
| `error_category` | text | check in (`auth`, `rate_limit`, `validation`, `media`, `platform`, `network`, `quota`, `unknown`) |
| `error_code` | text | Platform code |
| `error_message` | text | |
| `request_summary` | jsonb | Redacted: endpoint, content length, media count. **Never tokens** |
| `response_summary` | jsonb | Redacted |
| `external_post_id` | text | |

Unique: (`scheduled_post_id`, `attempt_number`). Indexes: (`workspace_id`, `started_at desc`), `post_variant_id`, `social_account_id`, `started_at` (retention).

### 4.15 `comments`

| Column | Type | Constraints / notes |
|---|---|---|
| `id` | uuid | PK |
| `workspace_id` | uuid | not null. FK → `workspaces` |
| `social_account_id` | uuid | not null. FK → `social_accounts` |
| `post_variant_id` | uuid | FK → `post_variants` on delete set null. Null when the post was not made in SocialFlow |
| `platform` | text | not null |
| `external_comment_id` | text | not null |
| `external_post_id` | text | not null |
| `parent_comment_id` | uuid | FK → `comments` on delete cascade |
| `external_parent_id` | text | |
| `direction` | text | not null. check in (`inbound`, `outbound`) |
| `author_external_id` | text | |
| `author_name` | text | |
| `author_avatar_url` | text | |
| `body` | text | not null |
| `status` | text | not null default `'new'`. check in (`new`, `read`, `replied`, `archived`, `deleted`) |
| `is_hidden` | boolean | not null default false |
| `sentiment` | text | check in (`positive`, `neutral`, `negative`) |
| `sentiment_score` | numeric(4,3) | −1 to 1 |
| `assigned_to` | uuid | FK → `profiles` on delete set null |
| `replied_by` | uuid | FK → `profiles` on delete set null |
| `platform_created_at` | timestamptz | not null |

Unique: (`social_account_id`, `external_comment_id`). Indexes: (`workspace_id`, `status`, `platform_created_at desc`), `post_variant_id`, `parent_comment_id`, (`social_account_id`, `external_post_id`, `platform_created_at desc`) for the sync cursor, and a partial index (`workspace_id`, `platform_created_at desc`, `id desc`) where `direction = 'inbound'` and `status in ('new', 'read', 'replied')` for the default list.
With a user session `status` can only be set to `new`, `read` or `archived` (`replied` and `deleted` are results of a platform call and are written by the server), and `assigned_to` must be an active member of the same workspace or null (trigger `comments_guard_user_update`).

### 4.16 `conversations`

| Column | Type | Constraints / notes |
|---|---|---|
| `id` | uuid | PK |
| `workspace_id` | uuid | not null. FK → `workspaces` |
| `social_account_id` | uuid | not null. FK → `social_accounts` |
| `platform` | text | not null |
| `external_conversation_id` | text | not null |
| `participant_external_id` | text | |
| `participant_name` | text | |
| `participant_avatar_url` | text | |
| `status` | text | not null default `'open'`. check in (`open`, `pending`, `closed`, `spam`) |
| `unread_count` | integer | not null default 0, >= 0 |
| `last_message_at` | timestamptz | |
| `last_message_preview` | text | Max 140 characters (check constraint) |
| `last_inbound_at` | timestamptz | Used to compute the reply window |
| `reply_window_expires_at` | timestamptz | Null when the platform has no window |
| `assigned_to` | uuid | FK → `profiles` on delete set null |

Unique: (`social_account_id`, `external_conversation_id`), (`workspace_id`, `id`), and (`social_account_id`, `participant_external_id`) where the participant id is not null: one conversation per person and account. Indexes: (`workspace_id`, `status`, `last_message_at desc`), (`social_account_id`, `last_message_at desc`), partial (`workspace_id`) where `unread_count > 0`.
A conversation first seen through a webhook has no thread id yet and is stored with `external_conversation_id = 'participant:<id>'`; `ensure_conversation()` replaces it with the platform's thread id when the sync job learns it. Rows are created by `ensure_conversation()` and their summary columns are moved by `ingest_message()`.
With a user session `unread_count` can only be set to `0` (mark as read) and `assigned_to` must be an active member of the same workspace or null (trigger `conversations_guard_user_update`).

### 4.17 `messages`

| Column | Type | Constraints / notes |
|---|---|---|
| `id` | uuid | PK |
| `workspace_id` | uuid | not null. FK → `workspaces` |
| `conversation_id` | uuid | not null. FK → `conversations` |
| `external_message_id` | text | Null until the platform confirms an outbound message |
| `direction` | text | not null. check in (`inbound`, `outbound`) |
| `sender_type` | text | not null. check in (`contact`, `member`, `automation`) |
| `sent_by` | uuid | FK → `profiles` on delete set null |
| `message_type` | text | not null default `'text'`. check in (`text`, `image`, `video`, `audio`, `file`, `template`, `system`) |
| `body` | text | |
| `attachments` | jsonb | not null default `'[]'` |
| `status` | text | not null. check in (`received`, `queued`, `sent`, `delivered`, `read`, `failed`) |
| `error_message` | text | |
| `platform_created_at` | timestamptz | |

Unique: (`conversation_id`, `external_message_id`); null external ids are distinct, so unconfirmed outbound messages never collide. Indexes: (`conversation_id`, `created_at`), (`conversation_id`, `platform_created_at desc`, `created_at desc`), `workspace_id`.
Read-only with a user session. Platform messages are stored through `ingest_message()`.

### 4.18 `automation_workflows`

| Column | Type | Constraints / notes |
|---|---|---|
| `id` | uuid | PK |
| `workspace_id` | uuid | not null. FK → `workspaces` |
| `name` | text | not null, length 1–120 |
| `description` | text | |
| `status` | text | not null default `'draft'`. check in (`draft`, `active`, `paused`, `error`) |
| `trigger_type` | text | not null. check in (`comment_received`, `message_received`, `post_published`, `post_failed`, `schedule`) |
| `trigger_config` | jsonb | not null default `'{}'`. Accounts, keywords, cron expression |
| `conditions` | jsonb | not null default `'[]'`. Must be a JSON array (check) |
| `actions` | jsonb | not null default `'[]'`. Ordered steps. Must be a JSON array (check) |
| `requires_approval` | boolean | not null default true. A check constraint keeps it true whenever an action sends something to another person (action type `send_reply`, `send_message` or `send_template_reply`), unless auto-send was enabled **for this workflow** |
| `auto_send_enabled` | boolean | not null default false. The audited auto-send opt-in, per workflow. Set only through `enable_workflow_auto_send()` / `disable_workflow_auto_send()` |
| `auto_send_daily_cap` | integer | > 0. Required while auto-send is on (check); the function accepts 1 to 10,000 |
| `auto_send_enabled_by` | uuid | FK → `profiles` on delete set null |
| `auto_send_enabled_at` | timestamptz | Required while auto-send is on (check) |
| `definition_version` | integer | not null default 1 |
| `last_run_at` | timestamptz | |
| `consecutive_failures` | integer | not null default 0. At 5 the workflow moves to `error` (`finish_automation_run`) |
| `created_by` | uuid | FK → `profiles` on delete set null |

Unique: (`workspace_id`, `id`). Index: (`workspace_id`, `status`), (`trigger_type`) where `status = 'active'`.
The workflow definition is stored in the separate columns `trigger_type`, `trigger_config`, `conditions` and `actions`; there is no single `definition` column. With a user session the `auto_send_*` columns, `last_run_at` and `consecutive_failures` are not writable (column grants).

### 4.19 `automation_runs`

| Column | Type | Constraints / notes |
|---|---|---|
| `id` | uuid | PK |
| `workspace_id` | uuid | not null. FK → `workspaces` |
| `workflow_id` | uuid | not null. FK → `automation_workflows` |
| `status` | text | not null default `'queued'`. check in (`queued`, `running`, `waiting_approval`, `succeeded`, `failed`, `skipped`, `cancelled`) |
| `dedupe_key` | text | not null. For example `comment:<id>` |
| `trigger_event` | jsonb | not null |
| `steps` | jsonb | not null default `'[]'`. Result of each step |
| `error_message` | text | Cut to 2,000 characters by `finish_automation_run` |
| `locked_by` | text | Worker run that claimed this run |
| `started_at` | timestamptz | |
| `finished_at` | timestamptz | Stays null while the run is `waiting_approval` |

Unique: (`workflow_id`, `dedupe_key`) — the same event never runs a workflow twice. Index: (`workspace_id`, `created_at desc`), (`status`, `created_at`) where `status in ('queued','running')`, `created_at` (retention).
A run that is already `running` is never handed out again by `claim_automation_runs()`: its side effects may have happened.

### 4.20 `ai_generations` (supporting)

| Column | Type | Constraints / notes |
|---|---|---|
| `id` | uuid | PK |
| `workspace_id` | uuid | not null. FK → `workspaces` |
| `user_id` | uuid | FK → `profiles` on delete set null. Null for automation |
| `kind` | text | not null. check in (`caption`, `hashtags`, `rewrite`, `repurpose`, `ideas`, `campaign`, `reply`, `sentiment`) |
| `provider` | text | not null |
| `model` | text | not null |
| `prompt_version` | text | not null |
| `input` | jsonb | not null. User input and options (no secrets) |
| `output` | jsonb | |
| `input_tokens` | integer | |
| `output_tokens` | integer | |
| `credits_used` | integer | not null default 1 |
| `status` | text | not null. check in (`succeeded`, `failed`, `blocked`) |
| `error_message` | text | |
| `latency_ms` | integer | Wall-clock time of the provider call. Null = not measured |
| `finish_reason` | text | check in (`stop`, `length`, `other`) |
| `provider_request_id` | text | The provider's own request id |
| `repaired` | boolean | not null default false. True when a repair request fixed malformed output |

Append-only. Index: (`workspace_id`, `created_at desc`).

### 4.21 `ai_reply_suggestions` (supporting)

The human-approval queue for AI replies.

| Column | Type | Constraints / notes |
|---|---|---|
| `id` | uuid | PK |
| `workspace_id` | uuid | not null. FK → `workspaces` |
| `target_type` | text | not null. check in (`comment`, `message`) |
| `comment_id` | uuid | FK → `comments` on delete cascade |
| `conversation_id` | uuid | FK → `conversations` on delete cascade |
| `ai_generation_id` | uuid | FK → `ai_generations` on delete set null |
| `automation_run_id` | uuid | FK → `automation_runs` on delete set null |
| `suggested_text` | text | not null |
| `final_text` | text | Text after human edits |
| `status` | text | not null default `'pending_approval'`. check in (`pending_approval`, `approved`, `rejected`, `sent`, `failed`, `expired`) |
| `reviewed_by` | uuid | FK → `profiles` on delete set null |
| `reviewed_at` | timestamptz | |
| `sent_at` | timestamptz | |
| `expires_at` | timestamptz | For example when the messaging window closes |

Check: exactly one of `comment_id` / `conversation_id` is set, matching `target_type`. Index: (`workspace_id`, `status`, `created_at`), partial (`expires_at`) where `status = 'pending_approval'`.
With a user session a publisher can update only `final_text` and `status`, and only on a row that is still `pending_approval`, to `approved` or `rejected` (trigger `ai_reply_suggestions_guard`, which also fills `reviewed_by` / `reviewed_at`). `sent`, `failed` and `expired` are written by the server; the cleanup job sets `expired` when `expires_at` has passed.

### 4.22 `analytics_snapshots`

| Column | Type | Constraints / notes |
|---|---|---|
| `id` | uuid | PK |
| `workspace_id` | uuid | not null. FK → `workspaces` |
| `social_account_id` | uuid | not null. FK → `social_accounts` |
| `post_variant_id` | uuid | FK → `post_variants` on delete cascade. Null for account-level rows |
| `scope` | text | not null. check in (`account`, `post`) |
| `platform` | text | not null |
| `snapshot_date` | date | not null. Day in UTC |
| `captured_at` | timestamptz | not null default now() |
| `impressions` | bigint | Null when the platform does not provide it |
| `views` | bigint | |
| `reach` | bigint | |
| `likes` | bigint | |
| `comments_count` | bigint | |
| `shares` | bigint | |
| `saves` | bigint | |
| `clicks` | bigint | |
| `followers` | bigint | Account scope |
| `engagement_rate` | numeric(8,5) | Computed by the app; formula stored in `raw_metrics.formula` |
| `raw_metrics` | jsonb | not null default `'{}'`. Original platform metric names and values |

Unique index: (`social_account_id`, `scope`, `post_variant_id`, `snapshot_date`) with `nulls not distinct` (one row per day; later captures on the same day update it).
Check: `scope = 'account'` rows have no `post_variant_id`; `scope = 'post'` rows have one.
Indexes: (`workspace_id`, `snapshot_date`), (`post_variant_id`, `snapshot_date`).
A null metric means "not available", never zero. The UI shows "—".

### 4.23 `prediction_models` (supporting)

| Column | Type | Constraints / notes |
|---|---|---|
| `id` | uuid | PK |
| `workspace_id` | uuid | not null. FK → `workspaces` |
| `social_account_id` | uuid | not null. FK → `social_accounts` |
| `model_type` | text | not null. check in (`baseline_bucket`, `ridge`, `logistic`) |
| `version` | integer | not null |
| `status` | text | not null. check in (`active`, `retired`, `insufficient_data`) |
| `trained_at` | timestamptz | not null |
| `training_sample_size` | integer | not null |
| `training_range` | daterange | |
| `parameters` | jsonb | not null. Bucket statistics or coefficients |
| `evaluation` | jsonb | not null. Measured on held-out data: `mae`, `mape`, `baseline_mae`, `interval_coverage`, `brier`, `test_size` |

Unique: (`social_account_id`, `model_type`, `version`). Partial unique: one `active` model per (`social_account_id`, `model_type`). The switch from one active model to the next is done by `promote_prediction_model()`.

### 4.24 `prediction_results`

| Column | Type | Constraints / notes |
|---|---|---|
| `id` | uuid | PK |
| `workspace_id` | uuid | not null. FK → `workspaces` |
| `post_id` | uuid | FK → `posts` on delete cascade |
| `post_variant_id` | uuid | FK → `post_variants` on delete cascade |
| `social_account_id` | uuid | not null. FK → `social_accounts` |
| `model_id` | uuid | not null. FK → `prediction_models` on delete **no action** (a model with stored predictions cannot be deleted; `no action` so a workspace hard-delete can cascade through both tables) |
| `features` | jsonb | not null. Inputs used (weekday, hour, media type, length bucket…) |
| `expected_impressions` | bigint | Middle estimate |
| `expected_likes` | bigint | |
| `expected_comments` | bigint | |
| `expected_engagement_rate` | numeric(8,5) | |
| `high_engagement_probability` | numeric(4,3) | 0 to 1 |
| `intervals` | jsonb | not null. Low and high value per metric |
| `sample_size` | integer | not null. History rows behind this estimate |
| `confidence_label` | text | not null. check in (`low`, `medium`, `high`) — derived from sample size and measured error, never invented |
| `actual` | jsonb | Filled 7 days after publishing |
| `evaluated_at` | timestamptz | |

Index: (`post_variant_id`), `post_id`, `social_account_id`, `model_id`, (`workspace_id`, `created_at desc`), (`model_id`) where `actual is not null`.

### 4.25 `notifications`

| Column | Type | Constraints / notes |
|---|---|---|
| `id` | uuid | PK |
| `workspace_id` | uuid | not null. FK → `workspaces` |
| `user_id` | uuid | not null. FK → `profiles` on delete cascade |
| `type` | text | not null, no check constraint. The application writes dotted names, for example `post.published`, `post.failed`, `post.needs_verification`, `post.approval_requested`, `post.rejected`, `account.needs_reauth`, `account.expiring_soon`, `member.role_changed`, `workspace.ownership_transferred`, `comment.assigned`. The older underscore names (`post_failed`, `account_needs_reauth`, …) are still recognised by `lib/notifications/preferences.ts` |
| `severity` | text | not null default `'info'`. check in (`info`, `success`, `warning`, `error`) |
| `title` | text | not null |
| `body` | text | |
| `entity_type` | text | |
| `entity_id` | uuid | |
| `action_url` | text | Relative path (check: starts with one `/`, not `//`) |
| `dedupe_key` | text | Avoids repeated identical notifications |
| `read_at` | timestamptz | |

Unique: (`user_id`, `dedupe_key`), built as a plain unique constraint instead of a partial index so the server can upsert on it; null keys are distinct, so rows without a key never collide. Indexes: `workspace_id`, (`user_id`, `created_at desc`), (`user_id`, `created_at desc`) where `read_at is null`.
A user reads, marks as read and deletes only the own rows, and only while still a member of the row's workspace. An insert broadcasts `notification.created` on the user's private Realtime channel (section 6.6).

### 4.26 `activity_logs`

Append-only audit log.

| Column | Type | Constraints / notes |
|---|---|---|
| `id` | uuid | PK |
| `workspace_id` | uuid | FK → `workspaces` on delete cascade. Null for account-level events |
| `actor_id` | uuid | FK → `profiles` on delete set null |
| `actor_type` | text | not null. check in (`user`, `system`, `automation`, `webhook`) |
| `action` | text | not null. Dotted lower-case name (check: `^[a-z0-9_]+(\.[a-z0-9_]+)+$`), for example `post.scheduled`, `member.role_changed`, `social_account.connected` |
| `entity_type` | text | |
| `entity_id` | uuid | |
| `metadata` | jsonb | not null default `'{}'`. Before/after values. **Never secrets or tokens** |
| `ip_address` | inet | |
| `user_agent` | text | |
| `created_at` | timestamptz | not null default now() |

Index: (`workspace_id`, `created_at desc`), (`workspace_id`, `entity_type`, `entity_id`), `actor_id`, `created_at` (retention).
Inserts are done by server code only (`lib/audit/log.ts` with the admin client, and `private.log_activity()` inside database functions). No update or delete policy exists; triggers reject `update`, `delete` and `truncate` for **every** role, including the secret key (`ACTIVITY_LOGS_IMMUTABLE`). The only changes that pass are the ones the database itself must make: `actor_id` set to null by the foreign key when a profile is deleted, rows removed by the cascade when their workspace is hard-deleted, and rows older than 24 months removed by `private.purge_activity_logs()`.

### 4.27 `webhook_events` (supporting, server-only)

| Column | Type | Constraints / notes |
|---|---|---|
| `id` | uuid | PK |
| `platform` | text | not null |
| `dedupe_key` | text | not null. The normalised event's key (for example `facebook:message:<mid>`), or `sha256:<hash of the raw body>` for a delivery with no event the app handles (stored with status `ignored`) |
| `workspace_id` | uuid | FK → `workspaces` on delete cascade. Filled after routing |
| `social_account_id` | uuid | FK → `social_accounts` on delete cascade |
| `payload` | jsonb | not null |
| `status` | text | not null default `'received'`. check in (`received`, `processed`, `ignored`, `failed`) |
| `error_message` | text | |
| `received_at` | timestamptz | not null default now() |
| `processed_at` | timestamptz | |
| `attempts` | integer | not null default 0. Failed processing attempts |
| `next_attempt_at` | timestamptz | When a failed event may be retried (back-off 5 min, 30 min, 2 h, 6 h; null after the fifth failure = given up) |

Unique: (`platform`, `dedupe_key`). Index: (`status`, `received_at`), `received_at`, `workspace_id`, `social_account_id`. No `created_at` / `updated_at`. RLS enabled, no policies. Rows older than 30 days are deleted by the cleanup job.

### 4.28 `usage_counters` (supporting)

| Column | Type | Constraints / notes |
|---|---|---|
| `workspace_id` | uuid | FK → `workspaces` |
| `period_start` | date | First day of the month (UTC) for the monthly metrics. `storage_bytes` is a running total, not a monthly one, so it always uses the fixed period `1970-01-01` (`private.usage_period_start()`) |
| `metric` | text | check in (`scheduled_posts`, `ai_credits`, `storage_bytes`, `x_spend_microusd`). No application code writes `x_spend_microusd` (there is no X adapter) |
| `value` | bigint | not null default 0, >= 0 |

Primary key: (`workspace_id`, `period_start`, `metric`). Updated only by the functions `private.increment_usage(...)` (a negative amount gives back credits or releases storage; the value never goes below zero), `private.consume_ai_credits(...)` and, for `scheduled_posts`, by `schedule_post()` / `cancel_scheduled_post()`. Members can read their own workspace rows.

### 4.29 `rate_limit_counters` (supporting, server-only)

| Column | Type | Constraints / notes |
|---|---|---|
| `key` | text | `<rule>:<scope>:<id>` as built by `rateLimitKey()` in `config/limits.ts`, for example `postWrite:user:<user_id>`, `teamInvitation:workspace:<workspace_id>`. No IP-based keys are written |
| `window_start` | timestamptz | Start of the fixed window (aligned to the epoch) |
| `count` | integer | not null default 0 |

Primary key: (`key`, `window_start`). Index: `window_start`. Used through `private.check_rate_limit(key, max_count, window_seconds)` which does one atomic `insert ... on conflict do update ... returning`; the server calls the service-role wrapper `public.check_rate_limit(p_key, p_max, p_window_seconds)`. RLS enabled, no policies. Rows older than one day are deleted by the cleanup job.

### 4.30 `private.job_heartbeats` (supporting, server-only)

Lives in the `private` schema, so it is not reachable through the Data API at all.

| Column | Type | Constraints / notes |
|---|---|---|
| `id` | uuid | PK |
| `job_name` | text | not null. The names in `lib/cron/run-job.ts`: `publish-due-posts`, `run-automations`, `sync-engagement`, `refresh-tokens`, `sync-analytics`, `train-predictions`, `cleanup` |
| `run_id` | uuid | not null, **unique** |
| `started_at` | timestamptz | not null default now() |
| `finished_at` | timestamptz | |
| `status` | text | not null default `'running'`. check in (`running`, `succeeded`, `failed`) |
| `stats` | jsonb | not null default `'{}'`. Counts: claimed, succeeded, failed |
| `error_message` | text | |

Index: (`job_name`, `started_at desc`). RLS is enabled and all grants are revoked. The cron routes write it through `public.start_job_run(job_name, run_id)` and `public.finish_job_run(run_id, status, stats, error_message)` (service role only). Admin health views read it through the `security definer` function `public.get_job_health(workspace_id)`, which returns only the latest run per job and when the job last succeeded; the caller must be an owner or admin of the workspace they pass (job health is not tenant data). Rows older than 14 days are deleted by the cleanup job.

## 5. Shared functions and triggers

```sql
-- Updated-at trigger, attached to every table that has updated_at
create or replace function public.set_updated_at()
returns trigger language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- Schema for helpers that must not be reachable through the Data API
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
grant usage on schema private to authenticated;   -- so policies can call the helpers
-- EXECUTE is granted function by function.

-- Workspaces the current user belongs to
create or replace function private.user_workspace_ids()
returns setof uuid
language sql stable security definer
set search_path = ''
as $$
  select wm.workspace_id
  from public.workspace_members wm
  join public.workspaces w on w.id = wm.workspace_id
  where wm.user_id = (select auth.uid())
    and wm.status = 'active'
    and w.deleted_at is null;
$$;

-- Workspaces where the current user has one of the given roles
create or replace function private.user_workspace_ids_with_role(allowed_roles text[])
returns setof uuid
language sql stable security definer
set search_path = ''
as $$
  select wm.workspace_id
  from public.workspace_members wm
  join public.workspaces w on w.id = wm.workspace_id
  where wm.user_id = (select auth.uid())
    and wm.status = 'active'
    and wm.role = any (allowed_roles)
    and w.deleted_at is null;
$$;
```

Why `security definer` helpers: a policy on `workspace_members` that queries `workspace_members` would recurse. The helpers run with the owner's rights, are fixed to an empty `search_path`, and live in a schema the Data API does not expose.

Built difference from the design: both helpers exclude soft-deleted workspaces, so deleting a workspace closes all of its data at once.

Other helpers in `private` (all with `set search_path = ''`):

| Helper | Purpose |
|---|---|
| `has_workspace_role(workspace_id, roles[])` | The same question for one workspace, for use inside functions and triggers |
| `user_can_edit_post(post_id)` | Publishers: any post; contributors: their own while `draft` or `pending_approval`. Used by the `post_variants` and `post_media` policies |
| `try_uuid(text)` | Text to uuid without raising on malformed input (storage paths, Realtime topics, RPC payloads) |
| `is_valid_timezone(text)` | True for a time zone name PostgreSQL knows |
| `is_service_role()` | True when the request carries a secret-key (service role) JWT |
| `usage_period_start(metric)` | First day of the current UTC month, or `1970-01-01` for `storage_bytes` |
| `log_activity(workspace_id, action, entity_type, entity_id, metadata)` | Audit entry written from inside a database function |
| `broadcast(topic, event, payload)` | `realtime.send()` on a private channel; never lets a Realtime problem fail the write that caused the event |
| `realtime_topic_allowed(topic)` | May the current user listen on this Realtime topic |
| `actions_send_externally(actions)` | Does a workflow's action list contain `send_reply`, `send_message` or `send_template_reply` |
| `invoke_cron_route(path)` | Calls one `/api/cron/*` route through `pg_net` (section 9.1) |
| `purge_activity_logs()` | The only way to delete audit rows, and only those older than 24 months |

Trigger functions: `handle_new_user`, `activity_logs_guard`, `notifications_broadcast`, `posts_guard_status`, `posts_check_ai_generation`, `post_variants_set_platform`, `posts_broadcast_status`, `publishing_attempts_guard`, `inbox_broadcast`, `ai_reply_suggestions_guard`, `engagement_guard_user_update`.

## 6. Row Level Security

### 6.1 Rules for every policy

These follow the Supabase RLS performance guide.

1. `alter table ... enable row level security` on every `public` table. The pgTAP file `001_schema_security.sql` fails if a table is missing it, is missing from the test registry, or has a grant for `anon`.
2. Every policy names its role: `to authenticated`. Nothing is granted to `anon`.
3. Wrap auth functions: `(select auth.uid())`, never bare `auth.uid()`.
4. No joins inside policies. Compare the row's `workspace_id` to a set: `workspace_id in (select private.user_workspace_ids())`. One built exception: the `post_variants` and `post_media` write policies also call `private.user_can_edit_post(post_id)`, because the right to change a child row depends on the parent post's author and status.
5. Index every column used in a policy (`workspace_id`, `user_id`).
6. Separate policies per operation (`select`, `insert`, `update`, `delete`). `update` policies have both `using` and `with check`.
7. Queries in application code still add an explicit `.eq('workspace_id', id)` filter. RLS is the safety net, not the filter.
8. Views are created with `security_invoker = true`. (No views exist in the built schema; read aggregations are `security invoker` functions.)
9. Roles come from `workspace_members` rows, not from JWT claims, so a role change takes effect immediately.

### 6.2 Role sets

| Name used below | Roles |
|---|---|
| `members` | owner, admin, editor, contributor, viewer |
| `writers` | owner, admin, editor, contributor |
| `publishers` | owner, admin, editor |
| `admins` | owner, admin |

### 6.3 Standard policy template

```sql
alter table public.posts enable row level security;

create policy "posts_select_members"
on public.posts for select to authenticated
using ( workspace_id in (select private.user_workspace_ids()) );

create policy "posts_insert_writers"
on public.posts for insert to authenticated
with check (
  workspace_id in (select private.user_workspace_ids_with_role(array['owner','admin','editor','contributor']))
  and author_id = (select auth.uid())
);

-- Publishers: any post. Contributors: their own, while draft or pending approval.
create policy "posts_update_writers"
on public.posts for update to authenticated
using (
  workspace_id in (select private.user_workspace_ids_with_role(array['owner','admin','editor']))
  or (
    author_id = (select auth.uid())
    and status in ('draft', 'pending_approval')
    and workspace_id in (select private.user_workspace_ids_with_role(array['contributor']))
  )
)
with check ( /* the same expression as "using" */ );

-- Publishers: any post. Contributors: their own drafts.
create policy "posts_delete_writers"
on public.posts for delete to authenticated
using (
  workspace_id in (select private.user_workspace_ids_with_role(array['owner','admin','editor']))
  or (
    author_id = (select auth.uid())
    and status = 'draft'
    and workspace_id in (select private.user_workspace_ids_with_role(array['contributor']))
  )
);
```

RLS decides **which rows**. Rules about **which state changes** are allowed (for example "a contributor cannot set status to `scheduled`") are enforced in Server Actions and in the database: by column grants, by guard triggers (`posts_guard_status`, `ai_reply_suggestions_guard`, `comments_guard_user_update`, `conversations_guard_user_update`) and by the functions in section 8. The guard triggers apply only to the `authenticated` and `anon` roles; the server (secret key) and `security definer` functions are not restricted by them.

### 6.4 Policy matrix

"Server" means only server code with the secret key writes this table; there is no browser policy for that operation.

| Table | Select | Insert | Update | Delete |
|---|---|---|---|---|
| `profiles` | Own row only. Name and avatar of team mates come from the function `get_workspace_members` | Trigger only | Own row | — (cascade from auth) |
| `subscription_plans` | All authenticated, `is_active` rows | Server | Server | Server |
| `workspaces` | members | Function `create_workspace` only | admins: `name`, `logo_path`, `timezone`, `approval_required`, `settings` (billing columns: Server) | Owner, through function `delete_workspace` (soft delete; no delete grant) |
| `workspace_members` | members of the same workspace | Functions `create_workspace` and `accept_invitation` only | admins, through function `set_member_role` (no update grant) | admins through function `remove_member`; self by policy (leave), never the owner |
| `workspace_invitations` | admins | admins (`invited_by` must be the caller) | admins: `status` (to `pending` or `revoked`), `role`, `token_hash`, `expires_at` (revoke, re-send) | admins |
| `social_accounts` | members | Server (OAuth callback) | admins: `display_name` only; rest Server | admins by policy. The app does not delete the row: disconnect goes through a Server Action that revokes the token and keeps the row as `disconnected`; a row with post variants cannot be deleted (foreign key) |
| `social_account_credentials` | **none** | Server | Server | Server |
| `oauth_states` | **none** | Server | Server | Server |
| `media_assets` | members | writers | writers (own uploads), publishers (all) | publishers; writers (own) |
| `posts` | members | writers | publishers; contributor (own, while `draft` or `pending_approval`) | publishers; contributor (own drafts) |
| `post_variants` | members | writers who may edit the parent post | Same rule as parent post: `content`, `platform_options`; result columns Server | Same rule as parent post |
| `post_media` | members | writers who may edit the parent post | Same rule: `position`, `alt_text` | Same rule |
| `scheduled_posts` | members | Functions `schedule_post`, `retry_post_variant`, `resolve_variant_verification` only | Functions `reschedule_post`, `cancel_scheduled_post`, `resolve_variant_verification`; worker fields Server | — |
| `publishing_attempts` | members | Server | Server | — |
| `comments` | members | Server (sync, reply) | publishers: `status`, `assigned_to` | — |
| `conversations` | members | Server | publishers: `status`, `assigned_to`, `unread_count` | — |
| `messages` | members | Server | Server | — |
| `automation_workflows` | members | admins (`created_by` must be the caller) | admins; `auto_send_*` only through `enable_workflow_auto_send` / `disable_workflow_auto_send` | admins |
| `automation_runs` | members | Server | Server | — |
| `ai_generations` | members | Server | — | — |
| `ai_reply_suggestions` | members | Server | publishers: `final_text`, `status` (`pending_approval` → `approved` / `rejected` only) | — |
| `analytics_snapshots` | members | Server | Server | — |
| `prediction_models` | members | Server | Server | — |
| `prediction_results` | members | Server | Server | — |
| `notifications` | Own rows (`user_id = (select auth.uid())`) in workspaces the user still belongs to | Server | Own rows: `read_at` only | Own rows |
| `activity_logs` | admins | Server | **never** | **never** |
| `webhook_events` | **none** | Server | Server | Server |
| `usage_counters` | members | Server | Server | — |
| `rate_limit_counters` | **none** | Server | Server | Server |

Column-level limits ("`read_at` only") are implemented with column grants: `revoke update on table ... from authenticated; grant update (read_at) on table ... to authenticated;`.

### 6.5 Storage policies

Both buckets are created by the `media` migration, not in `supabase/config.jsonc`.

Bucket `media`: private. Object path: `<workspace_id>/<asset_id>/<file_name>`.

```sql
create policy "media_select_members"
on storage.objects for select to authenticated
using (
  bucket_id = 'media'
  and private.try_uuid((storage.foldername(name))[1]) in (select private.user_workspace_ids())
);

create policy "media_insert_writers"
on storage.objects for insert to authenticated
with check (
  bucket_id = 'media'
  and private.try_uuid((storage.foldername(name))[1]) in
      (select private.user_workspace_ids_with_role(array['owner','admin','editor','contributor']))
);

create policy "media_delete_publishers"
on storage.objects for delete to authenticated
using (
  bucket_id = 'media'
  and private.try_uuid((storage.foldername(name))[1]) in
      (select private.user_workspace_ids_with_role(array['owner','admin','editor']))
);
```

Built difference: the first path segment is read with `private.try_uuid()` instead of a `::uuid` cast, so a malformed path is denied instead of raising an error. There is no `update` policy on `media` objects: a stored file cannot be overwritten with a user session.

Bucket `avatars`: public read (served by URL without a policy). Object path `<user_id>/<file_name>`. Policies `avatars_select_own`, `avatars_insert_own`, `avatars_update_own`, `avatars_delete_own` let a user list, write and remove only the own folder.

Bucket limits are set on the bucket itself (placeholders until plan limits are final):

| Bucket | Public | File size limit | Allowed MIME types |
|---|---|---|---|
| `media` | no | 500 MB (524,288,000 bytes) | `image/jpeg`, `image/png`, `image/webp`, `image/gif`, `video/mp4`, `video/quicktime`, `video/webm`, `application/pdf` |
| `avatars` | yes | 2 MB | `image/jpeg`, `image/png`, `image/webp` |

The local stack's global Storage limit is raised to 500 MiB in `supabase/config.jsonc` so the `media` bucket's own limit is the effective one.

### 6.6 Realtime

Notifications, post status and inbox updates use **Realtime Broadcast** on private channels with RLS on `realtime.messages`. Postgres Changes is not used.

| Channel | Events | Sent by trigger on |
|---|---|---|
| `user:<user_id>:notifications` | `notification.created` | `notifications` (insert) |
| `workspace:<workspace_id>:posts` | `post.status_changed`, `variant.status_changed` | `posts`, `post_variants` (status change) |
| `workspace:<workspace_id>:inbox` | `comment.created`, `message.created`, `conversation.updated` | `comments` (insert), `messages` (insert), `conversations` (insert or update) |

Built differences from the design:

- The triggers call `realtime.send()` through `private.broadcast()`, not `realtime.broadcast_changes()`. Payloads carry ids and status only; the UI re-reads the details through a normal query, so nothing sensitive travels on the channel.
- `private.broadcast()` swallows errors: a Realtime problem never fails the write that caused the event.
- There is one policy, `socialflow_realtime_receive` (`select` on `realtime.messages`), which uses `private.realtime_topic_allowed()`: the user's own notification topic, or a `posts` / `inbox` topic of a workspace the user belongs to. There is no insert policy, so a browser cannot broadcast into these channels.

## 7. Secure OAuth credential storage

**Decision: application-layer encryption (AES-256-GCM) with the key held in Vercel, ciphertext stored in a server-only table.**

| Step | Detail |
|---|---|
| Key | `TOKEN_ENCRYPTION_KEYS` environment variable (Vercel "Secret" type): a JSON map of version → 32-byte base64 key, for example `{"1":"…"}`. `TOKEN_ENCRYPTION_ACTIVE_VERSION` names the key used for new writes. |
| Encrypt | `lib/security/encryption.ts` (`server-only`). Node `crypto.createCipheriv('aes-256-gcm')`, random 12-byte IV per value, 16-byte tag, additional authenticated data = `social_account_id` (so a ciphertext copied to another row will not decrypt). |
| Store | `v<version>.<iv>.<tag>.<ciphertext>` in `social_account_credentials`. The same format is used for `oauth_states.pending_payload_ciphertext` and `code_verifier_ciphertext`, bound to the state row's id. |
| Read | Social tokens are decrypted only inside `lib/social/oauth/tokens.ts`, using the admin client (`SUPABASE_SECRET_KEY`) and always filtered by a trusted `workspace_id`. Decrypted values leave that module only wrapped in `Secret` and exist only in memory for the length of one request. (`lib/social/oauth/state.ts` also calls `decryptSecret`, for the PKCE verifier only, which is not used today.) |
| Never | In the browser, in logs, in `activity_logs`, in `publishing_attempts`, in error messages, in `NEXT_PUBLIC_*` variables. |
| Rotation | Add a new key version, switch the active version, re-encrypt, then remove the old key. Built so far: key versions in the keyring, reads by the version stored in the value, and `reencryptCredentials()` for one row in `tokens.ts`. **Not built:** a job or script that walks all rows and calls it. |
| Access control | RLS enabled with no policies, plus `revoke all ... from anon, authenticated`. The table is not readable with the publishable key under any login. |
| Disconnect | Call the platform's revoke endpoint when one exists, then delete the credentials row. The `social_accounts` row stays with status `disconnected` so post history keeps its account name. |

Why not Supabase Vault for these tokens: Vault keeps the key next to the data inside the same database, and anyone who can read `vault.decrypted_secrets` sees plaintext. With application-layer encryption a database dump alone is not enough to use the tokens. Vault **is** used for the two values the database itself needs to call the app: the cron shared secret (`cron_secret`) and the app's base URL (`app_base_url`) (section 9.1 and `PROJECT_ARCHITECTURE.md`, scheduling section). `pgsodium` is not used; Supabase has announced its deprecation.

## 8. Database functions for critical state changes

These are `security definer` functions in `public` (callable through `rpc`) that check the caller's role inside the function and keep multi-row changes in one transaction.

| Function | Who may call | What it does |
|---|---|---|
| `create_workspace(name, slug, timezone)` | Any authenticated user **with a verified email** | Inserts workspace (free plan) + owner membership; sets the user's default workspace when it is empty. Returns the workspace row. `CONFLICT` / `slug_taken` |
| `accept_invitation(token)` | Authenticated user whose verified email matches | Marks invitation accepted, inserts membership (an existing member keeps their role). Returns the workspace slug. A wrong person gets the same `NOT_FOUND` as an unknown token |
| `set_member_role(member_id, role)` | admins. Nobody changes the owner's role directly. Passing `owner` transfers ownership and only the owner may do it: the caller becomes admin, the target owner, `workspaces.owner_id` follows | Changes role, writes `activity_logs` (`member.role_changed` or `workspace.ownership_transferred`) |
| `remove_member(member_id)` | admins | Removes anybody except the owner. (Leaving is a plain delete of the own row, allowed by policy.) |
| `delete_workspace(workspace_id)` | Owner | Soft delete (`deleted_at`); clears it as anybody's default workspace |
| `get_workspace_members(workspace_id)` | members | The team list: name and avatar for every member; email (read from `auth.users`) only when the caller is an owner or admin |
| `create_post_with_variants(workspace_id, payload)` | writers | Inserts the post (always a draft), its variants and media links in one transaction. Returns the post id |
| `update_post_with_variants(post_id, payload, expected_updated_at)` | publishers; contributors for their own post while `draft` / `pending_approval` | Saves post row, variants and media in one transaction. Same payload as creation. `CONFLICT` / `stale_version` when `expected_updated_at` is not the row's `updated_at`; the accounts of a scheduled post cannot change. Returns the new `updated_at` |
| `reject_post(post_id, reason)` | publishers | `pending_approval` → `draft`, stores `rejection_reason` (required, max 500 characters), `rejected_by`, `rejected_at` |
| `dashboard_summary(workspace_id)`, `analytics_timeseries(workspace_id, from, to, account_ids)` | members | Read-only aggregations (`security invoker`, so RLS applies). `dashboard_summary` returns one jsonb object of counts, or null for a non-member. `analytics_timeseries` returns one row per day that has a snapshot, summed over the chosen accounts (range at most 731 days); a metric no account reported stays null |
| `analytics_top_posts(workspace_id, from, to, account_ids, limit)` | members | Ranks every post published in the range by the interactions of its newest snapshot (`security invoker`). Returns `{ published_count, unmeasured_count, posts }`, or null for a non-member |
| `schedule_post(post_id, scheduled_at, timezone)` | publishers; or the server (secret key) | The post must be `draft` or `approved` and every account of its open variants `active` or `expiring_soon` (`CONFLICT` / `account_not_ready`). Checks the plan limit (`LIMIT_REACHED` / `max_scheduled_posts_per_month`; one call counts as one scheduled post), sets post and variants to `scheduled`, inserts one `scheduled_posts` row per variant. Refuses only a time more than a minute in the past, so "publish now" uses the same path; the lead-time rule is checked by the Server Action |
| `reschedule_post(post_id, scheduled_at, timezone)` | publishers; or the server | Moves jobs that are still `pending` (`CONFLICT` / `no_pending_jobs` otherwise) |
| `cancel_scheduled_post(post_id)` | publishers; or the server | Cancels `pending` / `retry_wait` jobs and returns the post to `draft` unless part of it is already out or in flight. Refused while any job of the post is `processing`. Gives the plan allowance back when nothing was attempted yet |
| `retry_post_variant(variant_id)` | publishers; or the server | "Retry" on a `failed` variant: a new job with a new idempotency key, due now. Returns the job id |
| `resolve_variant_verification(variant_id, resolution, external_post_url)` | publishers; or the server | Settles a variant whose outcome is unknown (`needs_verification`): `published` records it as published; `retry` closes the old job and queues a fresh one |
| `enable_workflow_auto_send(workflow_id, daily_cap)`, `disable_workflow_auto_send(workflow_id)` | admins | The audited auto-send opt-in of one workflow (daily cap 1 to 10,000). Writes `activity_logs` (`automation.auto_send_enabled` / `automation.auto_send_disabled`). Which platforms allow automated replies is checked by the Server Action before the call |
| `get_job_health(workspace_id)` | admins | Latest run of each scheduled job and when it last succeeded (section 4.30) |

Not built as a function: there is no `approve_post`. Approval is a guarded update of `posts.status` (section 4.10).

Worker-only functions live in `private` and are called with the secret key:

| Function | What it does |
|---|---|
| `private.claim_due_publish_jobs(batch_size, worker_id, lock_seconds)` | Atomically claims due jobs, and stuck `processing` jobs whose lock expired, with `for update skip locked` (see architecture doc). Counts the attempt, sets the variants to `publishing`. Jobs of accounts that are `needs_reauth` or `disconnected` are skipped |
| `private.complete_publish_job(job_id, external_post_id, external_post_url)` | Closes a job as `completed` and sets the variant to `published` and the post status in one transaction. Idempotent for a job that is already completed |
| `private.fail_publish_job(job_id, category, message, retry_at)` | With a retry time, a retryable category (not `auth`, not `validation`) and attempts left: `retry_wait`. Otherwise `failed`. Category `auth` also moves the account to `needs_reauth`. Returns the job's new status |
| `private.continue_publish_job(job_id, platform_state, next_attempt_at)` | A multi-step publish needs another run: saves the resume state; does not count as an attempt |
| `private.mark_publish_job_needs_verification(job_id, message)` | The outcome is unknown: job and variant move to `needs_verification` |
| `private.release_publish_jobs(job_ids[], worker_id)` | The worker ran out of time before starting these: back to the queue, attempt not counted |
| `private.fail_missed_publish_jobs(default_hours)` | A job still `pending` long after its time is failed as `missed_window` instead of being published very late. Threshold: `workspaces.settings.missed_window_hours`, else the argument (default 24) |
| `private.claim_automation_runs(batch_size, worker_id)` | Same claim pattern for queued runs of `active` workflows |
| `private.finish_automation_run(run_id, status, steps, error_message)` | Closes a run and keeps the workflow's failure counter; five failures in a row move the workflow to `error`. Returns the workflow's status |
| `private.recompute_post_status(post_id)` | Derives `posts.status` from its variants |
| `private.run_retention_cleanup()` | The database part of the daily cleanup (section 10). Returns the counters as jsonb |
| `private.increment_usage(workspace_id, metric, amount)` | Atomic counter update, returns the new value |
| `private.consume_ai_credits(workspace_id, amount, limit)` | Locks this month's `ai_credits` counter, checks the limit (null = unlimited) and consumes in one step. Returns `{ allowed, used, limit, remaining }` |
| `private.ensure_conversation(workspace_id, social_account_id, external_conversation_id, participant_external_id, participant_name, participant_avatar_url)` | Atomic insert-or-get of a conversation; upgrades a synthetic thread id to the real one. Returns `(conversation_id, created)` |
| `private.ingest_message(workspace_id, conversation_id, external_message_id, direction, message_type, platform_created_at, preview, body, attachments, reply_window_expires_at, sender_type, sent_by)` | Stores a message once and moves `unread_count` / `last_message_*` in the same transaction; the preview never moves backwards. Returns `(message_id, inserted)` |
| `private.promote_prediction_model(model_id)` | Retires the active model of the same account and type and activates this one, in one transaction |
| `private.check_rate_limit(key, max_count, window_seconds)` | Returns allowed / not allowed |

Functions in `private` are reached from the server through thin `public` wrappers of the same name that are executable **only** by `service_role` (`revoke execute ... from public, anon, authenticated`). Every worker function above has such a wrapper except `recompute_post_status`, which is only called from other database functions. `start_job_run` and `finish_job_run` (section 4.30) exist only in `public`, also for `service_role` only.

The table and function types the application uses are generated into `types/database.types.ts` (`npm run db:types`).

## 9. Migrations

Migrations are plain SQL files in `supabase/migrations/`, created with `supabase migration new <name>` and committed to Git. Nobody edits the production schema by hand.

**As built:** the 17 files below have been applied to the local stack only. CI (`.github/workflows/ci.yml`) starts a local database, runs `supabase db reset`, runs the pgTAP suite and fails when `types/database.types.ts` differs from the generated types. The workflow that would apply migrations to a hosted project (`supabase db push`) has **not** been created, and the hosted Supabase project has no schema applied.

| Order | File (timestamp prefix omitted) | Content | Phase |
|---|---|---|---|
| 1 | `extensions_and_private_schema.sql` | `private` schema, `pg_cron`, `pg_net`, `set_updated_at()`, `try_uuid`, `is_valid_timezone`, `is_service_role` | 3 |
| 2 | `profiles_and_plans.sql` | `profiles`, `subscription_plans`, new-user trigger, the three plan rows | 2 |
| 3 | `workspaces_and_members.sql` | `workspaces`, `workspace_members`, `workspace_invitations`, helper functions, workspace functions | 2 |
| 4 | `rls_core.sql` | Grants and policies for the tables above | 2 |
| 5 | `activity_logs_and_notifications.sql` | Both tables, immutability triggers, policies, the Realtime broadcast helper and channel policy | 3 |
| 6 | `rate_limit_and_usage.sql` | `rate_limit_counters`, `usage_counters`, functions | 3 |
| 7 | `social_accounts.sql` | `social_accounts`, `social_account_credentials`, `oauth_states`, policies | 4 |
| 8 | `media.sql` | `media_assets`, storage buckets and storage policies | 6 |
| 9 | `posts.sql` | `posts`, `post_variants`, `post_media`, policies, status guard, `create_post_with_variants`, Realtime triggers | 6 |
| 10 | `scheduling.sql` | `scheduled_posts`, `publishing_attempts`, schedule / reschedule / cancel / retry / verification functions, worker functions | 7 |
| 11 | `cron_jobs.sql` | `pg_cron` schedules that call the app (reads URL and secret from Vault), `private.job_heartbeats`, heartbeat and job-health functions | 7 |
| 12 | `engagement.sql` | `comments`, `conversations`, `messages`, `webhook_events`, realtime triggers | 8 |
| 13 | `ai.sql` | `ai_generations`, `ai_reply_suggestions`, review guard | 9 |
| 14 | `automations.sql` | `automation_workflows`, `automation_runs`, approval rule, auto-send opt-in, worker functions | 10 |
| 15 | `analytics_and_predictions.sql` | `analytics_snapshots`, `prediction_models`, `prediction_results` | 11 |
| 16 | `retention_cleanup.sql` | `run_retention_cleanup()` for the cleanup job | — |
| 17 | `followups.sql` | Conversation uniqueness per participant, `ensure_conversation`, `ingest_message`, user-update guard for comments and conversations, engagement indexes, sync and webhook retry columns, `promote_prediction_model`, `consume_ai_credits`, provider facts on `ai_generations`, `update_post_with_variants`, `reject_post` and the rejection columns, `analytics_top_posts` | — |

Rules:
- One purpose per migration. Never edit a migration that has been applied to a shared environment; write a new one.
- Every migration that creates a table also enables RLS and adds its policies in the same file.
- Destructive changes (drop column, drop table) are done in two releases: stop using it first, drop it in a later release.
- After every schema change: `npm run db:types` (`supabase gen types typescript --local --schema public > types/database.types.ts`) and commit the result. CI fails if the generated file differs.
- `supabase/seed.sql` holds local-only data and runs after the migrations on `npm run db:reset`: the plans, two demo workspaces (`acme`, `globex`), one user per role in each (`owner@acme.test` … `viewer@globex.test`, one shared local-only password written in the file's header), four mock connected accounts without a `social_account_credentials` row (so nothing can be published from them) and sample posts, one per main status. It contains no real credentials. Never run it against a hosted project.
- The Supabase CLI configuration is `supabase/config.jsonc`. Only `public` and `graphql_public` are exposed through the Data API; `private` must never be added there.

### 9.1 Scheduled jobs (`pg_cron`)

Created by the `cron_jobs` migration. Each job runs `select private.invoke_cron_route('<path>')`, which posts to the app through `pg_net` with `Authorization: Bearer <cron secret>` (5-second timeout). The base URL and the secret are **not** in the migration: they are read from Supabase Vault (`app_base_url`, `cron_secret`) each time a job runs. Until both secrets exist (for example on a fresh local stack) every job is a no-op. The path must match `^/api/cron/[a-z0-9-]+$`.

| Job name | Schedule (UTC) | Route |
|---|---|---|
| `publish-due-posts` | every minute | `/api/cron/publish` |
| `run-automations` | every minute | `/api/cron/run-automations` |
| `sync-engagement` | every 5 minutes | `/api/cron/sync-engagement` |
| `refresh-tokens` | minute 7 of every hour | `/api/cron/refresh-tokens` |
| `sync-analytics` | minute 23 of every hour | `/api/cron/sync-analytics` |
| `train-predictions` | 03:00 daily | `/api/cron/train-predictions` |
| `cleanup` | 04:00 daily | `/api/cron/cleanup` |

All seven routes exist in `app/api/cron/`. `vercel.json` additionally lists `/api/cron/publish` every 5 minutes as a second trigger. The pgTAP suite checks that the jobs exist and that `invoke_cron_route` reads the URL and secret from Vault. The schedules have not been exercised on a hosted project: nothing is deployed.

## 10. Data retention

| Data | Kept for | Removed by |
|---|---|---|
| `oauth_states` | 1 day after `expires_at` | `run_retention_cleanup()` |
| `rate_limit_counters` | 1 day | `run_retention_cleanup()` |
| `webhook_events` | 30 days | `run_retention_cleanup()` |
| `private.job_heartbeats` | 14 days | `run_retention_cleanup()` |
| `cron.job_run_details`, `net._http_response` | 7 days (pg_net keeps responses 6 hours by itself). Best effort: skipped quietly where the table is missing or not permitted | `run_retention_cleanup()` |
| `publishing_attempts`, `automation_runs` | 12 months | `run_retention_cleanup()` |
| `activity_logs` | 24 months | `run_retention_cleanup()` through `purge_activity_logs()` |
| Soft-deleted `media_assets` and their files | 30 days; the storage quota is given back | Cleanup worker (`features/maintenance/worker.ts`), because it needs the Storage API |
| Uploads abandoned in status `uploading` | 24 hours, with their partial files | Cleanup worker |
| Deleted workspace | Soft-deleted at once (all data closed by RLS). **Hard-deleting the rows and files after 30 days is not built** | — |

The cleanup job (`/api/cron/cleanup`, 04:00 UTC) also makes two state changes that are due: pending `workspace_invitations` past `expires_at` become `expired`, and `ai_reply_suggestions` in `pending_approval` past `expires_at` become `expired`.

## 11. Official references used

| Topic | URL |
|---|---|
| Row Level Security | https://supabase.com/docs/guides/database/postgres/row-level-security |
| RLS performance | https://supabase.com/docs/guides/troubleshooting/rls-performance-and-best-practices-Z5Jjwv |
| Custom claims and RBAC | https://supabase.com/docs/guides/database/postgres/custom-claims-and-role-based-access-control-rbac |
| Vault | https://supabase.com/docs/guides/database/vault |
| pgsodium deprecation | https://supabase.com/docs/guides/database/extensions/pgsodium |
| Storage access control | https://supabase.com/docs/guides/storage/security/access-control |
| Realtime (Broadcast recommended) | https://supabase.com/docs/guides/realtime/subscribing-to-database-changes |
| Cron | https://supabase.com/docs/guides/cron |
| pg_net | https://supabase.com/docs/guides/database/extensions/pg_net |
| Local development and migrations | https://supabase.com/docs/guides/local-development/overview |
| Generating types | https://supabase.com/docs/guides/api/rest/generating-types |
| API keys | https://supabase.com/docs/guides/api/api-keys |

## 12. Database tests (pgTAP)

The suite is in `supabase/tests/` and runs with `npm run test:db` (`supabase test db`) against the local stack; CI runs it after `supabase db reset`. `000_helpers.sql` creates a `tests` schema in the local database with fixtures (two workspaces, one user per role in each, one row in every table) and helpers to act as a user, as `anon` or as `service_role`. Every other file runs inside `begin ... rollback`.

| File | What it checks |
|---|---|
| `001_schema_security.sql` | Catalog checks: RLS on every `public` table and on `private.job_heartbeats`; every table is in the test registry; tenant tables carry `workspace_id`; nothing is granted to `anon`; server-only tables have no policies and no grants; policy shape; function settings and grants; indexes; storage buckets and cron jobs |
| `010_cross_tenant.sql` | For every tenant table in the registry: the owner of workspace B and the anonymous role try select, insert, update and delete on workspace A's rows |
| `020_core_rls_and_rpcs.sql` | `profiles`, `subscription_plans`, `workspaces`, `workspace_members`, `workspace_invitations` per role; `create_workspace`, `accept_invitation`, `set_member_role`, ownership transfer, `remove_member`, `get_workspace_members`, `delete_workspace` |
| `030_activity_notifications_realtime.sql` | `activity_logs` read access and immutability for every role including the secret key, the 24-month purge; `notifications` and their de-duplication; the Realtime broadcast trigger and channel authorization |
| `040_rate_limit_and_usage.sql` | `check_rate_limit` (service role only, window counting), `usage_counters` |
| `050_accounts_media_storage.sql` | `social_accounts`, the server-only `social_account_credentials` and `oauth_states`, `media_assets` per role, storage policies for `media` and `avatars` |
| `060_posts.sql` | `posts`, `post_variants`, `post_media` per role, the status guard, `create_post_with_variants` including atomicity |
| `070_scheduling.sql` | `scheduled_posts` and `publishing_attempts` are closed to direct writes; `schedule_post` (refusals, plan limit, happy path), one active job per variant, `reschedule_post`, `cancel_scheduled_post`, `claim_due_publish_jobs` (two claims in a row, stuck jobs, paused accounts), `complete_publish_job`, `fail_publish_job`, `retry_post_variant`, `release_publish_jobs`, `fail_missed_publish_jobs`, `continue_publish_job`, `needs_verification`, `partially_published` |
| `080_engagement_ai_automations.sql` | `comments`, `conversations`, `messages`, `webhook_events`, `ai_generations`, `ai_reply_suggestions` (review guard), `automation_workflows` (approval rule, auto-send opt-in), `automation_runs` (dedupe key, `claim_automation_runs`, `finish_automation_run`) |
| `090_analytics_cron_retention.sql` | `analytics_snapshots`, `prediction_models`, `prediction_results` (read-only, one row per day), `analytics_timeseries`, `dashboard_summary`, cron invocation through Vault, job heartbeats and `get_job_health`, `run_retention_cleanup` |
| `100_followups_engagement_ai_predictions.sql` | Migration 17, part 1: conversation uniqueness, `ensure_conversation`, `ingest_message`, the comment / conversation update guard, the sync and webhook retry columns, `consume_ai_credits`, `promote_prediction_model` |
| `110_followups_posts_analytics.sql` | Migration 17, part 2: `analytics_top_posts`, `update_post_with_variants` (who may call it, version check, variants and media, atomicity, status rules), `reject_post` and the rejection columns |

pgTAP runs in one session, so "two workers at the same time" is covered there as two claims in a row. Real parallel calls are the job of the integration tests in `tests/integration/` (see `TESTING_STRATEGY.md`).

## Addendum: migration 18, security hardening (2026-12-01)

`20261130100200_security_hardening.sql` (expand-only). The reasons are in `SECURITY_ARCHITECTURE.md` section 19.

- **Column:** `automation_runs.available_at timestamptz` (nullable). `claim_automation_runs` skips a run until that time.
- **Grants removed from `authenticated`:** `update (status, size_bytes, mime_type, kind)` on `media_assets`; `delete` on `social_accounts` (policy `social_accounts_delete_admins` dropped).
- **Storage:** policy `media_insert_writers` also requires `private.media_upload_reserved(name)`.
- **Functions for signed-in users:** `approve_post(p_post_id uuid, p_expected_updated_at timestamptz default null) returns void` (new); `reject_post(p_post_id uuid, p_reason text, p_expected_updated_at timestamptz default null) returns void` (the two-argument form is dropped); `schedule_post`, `reschedule_post`, `cancel_scheduled_post` and `accept_invitation` replaced with the same signatures.
- **Functions for the service role only:** `defer_automation_run(p_run_id uuid, p_until timestamptz) returns void`; `release_rate_limit(p_key text, p_window_seconds integer) returns integer`.
- **Triggers:** `post_variants_touch_post`, `post_media_touch_post`, `automation_workflows_guard`, `automation_workflows_audit_delete`, `workspace_invitations_guard`; `private.posts_guard_status()` replaced so `approved` cannot be set by a table update.
- **Tests:** `supabase/tests/120_security_hardening.sql` (232 tests). The pgTAP suite is 1,796 tests in 14 files; there are 18 migrations.
