# SocialFlow AI — Database Schema

> Part of the SocialFlow AI blueprint. Read `PROJECT_CREATION_BLUEPRINT.md` first.
> Database: Supabase PostgreSQL (Postgres 15 or later). Research date: 2026-11-28.
> The SQL in this file is the **design**. It has not been run. Phase 3 turns it into migration files and proves it with `supabase db reset` and the RLS test suite.

## 1. Conventions

| Topic | Rule |
|---|---|
| Schemas | `public` = tables reachable through the Data API (always with RLS). `private` = helper functions and server-only tables; **not** in the exposed schemas list. |
| Names | `snake_case`, plural table names, singular column names. |
| Primary keys | `id uuid primary key default gen_random_uuid()` unless stated. |
| Tenant column | Every tenant table has `workspace_id uuid not null references workspaces(id) on delete cascade`, even child tables. This keeps RLS policies simple and fast (no joins). |
| Timestamps | `created_at timestamptz not null default now()`, `updated_at timestamptz not null default now()` with a shared `set_updated_at()` trigger. Append-only tables have only `created_at`. |
| Time zone | All instants are `timestamptz` (stored in UTC). The IANA zone name chosen by the user is stored next to it as `text` where it matters. |
| Status fields | `text` + `check` constraint (easier to extend in a migration than a Postgres enum). The allowed values are listed per table. |
| Soft delete | Only where users expect recovery or history: `workspaces`, `posts`, `media_assets` (`deleted_at`). Everything else is hard-deleted. |
| Money | Integer minor units (`*_cents`) plus `currency`. |
| JSON | `jsonb` only for flexible, non-relational data (platform options, raw metrics). Never for data that needs a foreign key or an RLS check. |
| Foreign keys | Every foreign key column gets an index. |
| RLS | Enabled on **every** table in `public`. A table with RLS enabled and no policy is closed to browsers by design. |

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

Every table also has `created_at` and `updated_at` as described in section 1 unless the notes say "append-only". "FK" columns reference `id` of the named table. Unless a different rule is written, foreign keys use `on delete cascade` when the parent is the owner of the row and `on delete set null` when it is only a reference to a person.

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

- A trigger on `auth.users` (`after insert`) creates the profile row. The function is `security definer`, lives in `private`, and has `set search_path = ''`.
- Email is **not** copied here; it is read from the auth claims. Team lists that need emails get them through a server-side function.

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

Seeded in `supabase/seed.sql` (local) and by a data migration (production). Read-only for all users.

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

Indexes: `owner_id`, `plan_id`.
Creation happens only through the function `create_workspace(name, slug, timezone)`, which inserts the workspace and the owner membership in one transaction.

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
| `email` | text | not null, stored lower-case |
| `role` | text | not null. check in (`admin`, `editor`, `contributor`, `viewer`) |
| `token_hash` | text | not null, **unique**. SHA-256 of the invitation token. The raw token exists only in the email link |
| `invited_by` | uuid | FK → `profiles` on delete set null |
| `status` | text | not null default `'pending'`. check in (`pending`, `accepted`, `revoked`, `expired`) |
| `expires_at` | timestamptz | not null (7 days) |
| `accepted_at` | timestamptz | |

Unique: (`workspace_id`, `email`) where `status = 'pending'`.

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

Unique: (`workspace_id`, `platform`, `external_account_id`). Indexes: (`workspace_id`, `status`), (`status`, `token_expires_at`), (`engagement_sync_attempted_at` nulls first, `id`).
**No token columns here.** This table is safe to read from the browser.

### 4.7 `social_account_credentials`

| Column | Type | Constraints / notes |
|---|---|---|
| `social_account_id` | uuid | PK. FK → `social_accounts` on delete cascade |
| `workspace_id` | uuid | not null. FK → `workspaces` |
| `access_token_ciphertext` | text | not null. `v<key_version>.<iv>.<auth_tag>.<ciphertext>` (base64url parts) |
| `refresh_token_ciphertext` | text | Same format |
| `token_type` | text | For example `bearer`, `page`, `bot` |
| `key_version` | integer | not null. Which encryption key was used |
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
| `code_verifier_ciphertext` | text | PKCE verifier, encrypted |
| `redirect_to` | text | Relative path only |
| `pending_payload_ciphertext` | text | Encrypted token set, held only while the user picks which Pages or channels to add |
| `expires_at` | timestamptz | not null (10 minutes) |
| `consumed_at` | timestamptz | Single use |

RLS enabled, no policies. Old rows are removed by the cleanup job.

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

Indexes: (`workspace_id`, `created_at desc`) where `deleted_at is null`; GIN on `tags`; (`workspace_id`, `checksum_sha256`).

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

Indexes: (`workspace_id`, `status`, `scheduled_at`), (`workspace_id`, `created_at desc`), `author_id`, `rejected_by`.
The rejection columns are not in the update grant of `authenticated`. Every member can read them through RLS like the rest of the post; the app shows the reason only to the author and to members who may approve posts.
`posts.status` is a **summary** computed from its variants by the function `private.recompute_post_status(post_id)` (called by the publisher), never set directly by the browser.

### 4.11 `post_variants`

One row per (post, social account). Holds the platform-specific version and the publishing result.

| Column | Type | Constraints / notes |
|---|---|---|
| `id` | uuid | PK |
| `workspace_id` | uuid | not null. FK → `workspaces` |
| `post_id` | uuid | not null. FK → `posts` |
| `social_account_id` | uuid | not null. FK → `social_accounts` on delete restrict (disconnecting keeps history: the account row is kept with status `disconnected`) |
| `platform` | text | not null. Copied from the account for fast filtering |
| `content` | text | Null = use `posts.content` |
| `platform_options` | jsonb | not null default `'{}'`. Validated by a per-platform schema: YouTube `title`/`privacyStatus`, Pinterest `board_id`, Instagram `media_type`, Reddit `subreddit`… |
| `status` | text | not null default `'pending'`. check in (`pending`, `scheduled`, `publishing`, `published`, `failed`, `cancelled`, `needs_verification`) |
| `external_post_id` | text | Set after success |
| `external_post_url` | text | |
| `published_at` | timestamptz | |
| `error_code` | text | Last failure, user-safe |
| `error_message` | text | |

Unique: (`post_id`, `social_account_id`). Indexes: (`workspace_id`, `status`), `social_account_id`, (`social_account_id`, `external_post_id`).

### 4.12 `post_media`

| Column | Type | Constraints / notes |
|---|---|---|
| `id` | uuid | PK |
| `workspace_id` | uuid | not null. FK → `workspaces` |
| `post_id` | uuid | not null. FK → `posts` |
| `post_variant_id` | uuid | FK → `post_variants`. Null = applies to all variants |
| `media_asset_id` | uuid | not null. FK → `media_assets` on delete restrict |
| `position` | integer | not null default 0 |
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
| `last_error_category` | text | |
| `last_error_message` | text | |
| `completed_at` | timestamptz | |
| `created_by` | uuid | FK → `profiles` on delete set null |

Indexes:
- **Due-job index:** `(next_attempt_at) where status in ('pending', 'retry_wait')`
- **Stuck-job index:** `(lock_expires_at) where status = 'processing'`
- **One active job per variant:** `unique (post_variant_id) where status in ('pending', 'processing', 'retry_wait', 'needs_verification')`
- (`workspace_id`, `scheduled_at`) for the calendar; `social_account_id`.

### 4.14 `publishing_attempts`

Append-only log. Never updated after `finished_at` is set.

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

Unique: (`scheduled_post_id`, `attempt_number`). Indexes: (`workspace_id`, `started_at desc`), `post_variant_id`.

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
| `unread_count` | integer | not null default 0 |
| `last_message_at` | timestamptz | |
| `last_message_preview` | text | Max 140 characters |
| `last_inbound_at` | timestamptz | Used to compute the reply window |
| `reply_window_expires_at` | timestamptz | Null when the platform has no window |
| `assigned_to` | uuid | FK → `profiles` on delete set null |

Unique: (`social_account_id`, `external_conversation_id`), and (`social_account_id`, `participant_external_id`) where the participant id is not null: one conversation per person and account. Indexes: (`workspace_id`, `status`, `last_message_at desc`), (`social_account_id`, `last_message_at desc`), partial (`workspace_id`) where `unread_count > 0`.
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

Unique: (`conversation_id`, `external_message_id`). Indexes: (`conversation_id`, `created_at`), (`conversation_id`, `platform_created_at desc`, `created_at desc`).

### 4.18 `automation_workflows`

| Column | Type | Constraints / notes |
|---|---|---|
| `id` | uuid | PK |
| `workspace_id` | uuid | not null. FK → `workspaces` |
| `name` | text | not null |
| `description` | text | |
| `status` | text | not null default `'draft'`. check in (`draft`, `active`, `paused`, `error`) |
| `trigger_type` | text | not null. check in (`comment_received`, `message_received`, `post_published`, `post_failed`, `schedule`) |
| `trigger_config` | jsonb | not null default `'{}'`. Accounts, keywords, cron expression |
| `conditions` | jsonb | not null default `'[]'` |
| `actions` | jsonb | not null default `'[]'`. Ordered steps |
| `requires_approval` | boolean | not null default true. A check constraint keeps it true whenever an action is a public reply or a direct message, unless the workspace has explicitly enabled auto-send (see architecture doc) |
| `definition_version` | integer | not null default 1 |
| `last_run_at` | timestamptz | |
| `consecutive_failures` | integer | not null default 0. At 5 the workflow moves to `error` |
| `created_by` | uuid | FK → `profiles` on delete set null |

Index: (`workspace_id`, `status`), (`trigger_type`) where `status = 'active'`.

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
| `error_message` | text | |
| `started_at` | timestamptz | |
| `finished_at` | timestamptz | |

Unique: (`workflow_id`, `dedupe_key`) — the same event never runs a workflow twice. Index: (`workspace_id`, `created_at desc`), (`status`) where `status in ('queued','running')`.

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

Check: exactly one of `comment_id` / `conversation_id` is set, matching `target_type`. Index: (`workspace_id`, `status`, `created_at`).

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

Unique: (`social_account_id`, `model_type`, `version`). Partial unique: one `active` model per (`social_account_id`, `model_type`).

### 4.24 `prediction_results`

| Column | Type | Constraints / notes |
|---|---|---|
| `id` | uuid | PK |
| `workspace_id` | uuid | not null. FK → `workspaces` |
| `post_id` | uuid | FK → `posts` on delete cascade |
| `post_variant_id` | uuid | FK → `post_variants` on delete cascade |
| `social_account_id` | uuid | not null. FK → `social_accounts` |
| `model_id` | uuid | not null. FK → `prediction_models` on delete restrict |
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

Index: (`post_variant_id`), (`workspace_id`, `created_at desc`), (`model_id`) where `actual is not null`.

### 4.25 `notifications`

| Column | Type | Constraints / notes |
|---|---|---|
| `id` | uuid | PK |
| `workspace_id` | uuid | not null. FK → `workspaces` |
| `user_id` | uuid | not null. FK → `profiles` on delete cascade |
| `type` | text | not null. For example `post_failed`, `post_published`, `account_needs_reauth`, `approval_requested`, `reply_needs_approval`, `invite_accepted`, `limit_reached` |
| `severity` | text | not null default `'info'`. check in (`info`, `success`, `warning`, `error`) |
| `title` | text | not null |
| `body` | text | |
| `entity_type` | text | |
| `entity_id` | uuid | |
| `action_url` | text | Relative path |
| `dedupe_key` | text | Avoids repeated identical notifications |
| `read_at` | timestamptz | |

Unique: (`user_id`, `dedupe_key`) where `dedupe_key is not null`. Index: (`user_id`, `created_at desc`) where `read_at is null`.

### 4.26 `activity_logs`

Append-only audit log.

| Column | Type | Constraints / notes |
|---|---|---|
| `id` | uuid | PK |
| `workspace_id` | uuid | FK → `workspaces` on delete cascade. Null for account-level events |
| `actor_id` | uuid | FK → `profiles` on delete set null |
| `actor_type` | text | not null. check in (`user`, `system`, `automation`, `webhook`) |
| `action` | text | not null. Dotted name, for example `post.scheduled`, `member.role_changed`, `account.connected` |
| `entity_type` | text | |
| `entity_id` | uuid | |
| `metadata` | jsonb | not null default `'{}'`. Before/after values. **Never secrets or tokens** |
| `ip_address` | inet | |
| `user_agent` | text | |
| `created_at` | timestamptz | not null default now() |

Index: (`workspace_id`, `created_at desc`), (`workspace_id`, `entity_type`, `entity_id`).
Inserts are done by server code only. No update or delete policy exists; a trigger rejects `update` and `delete`.

### 4.27 `webhook_events` (supporting, server-only)

| Column | Type | Constraints / notes |
|---|---|---|
| `id` | uuid | PK |
| `platform` | text | not null |
| `dedupe_key` | text | not null. Platform event ID, or SHA-256 of the raw body when none exists |
| `workspace_id` | uuid | FK → `workspaces` on delete cascade. Filled after routing |
| `social_account_id` | uuid | FK → `social_accounts` on delete cascade |
| `payload` | jsonb | not null |
| `status` | text | not null default `'received'`. check in (`received`, `processed`, `ignored`, `failed`) |
| `error_message` | text | |
| `received_at` | timestamptz | not null default now() |
| `processed_at` | timestamptz | |
| `attempts` | integer | not null default 0. Failed processing attempts |
| `next_attempt_at` | timestamptz | When a failed event may be retried (back-off 5 min, 30 min, 2 h, 6 h; null after the fifth failure = given up) |

Unique: (`platform`, `dedupe_key`). Index: (`status`, `received_at`). RLS enabled, no policies. Rows older than 30 days are deleted by the cleanup job.

### 4.28 `usage_counters` (supporting)

| Column | Type | Constraints / notes |
|---|---|---|
| `workspace_id` | uuid | FK → `workspaces` |
| `period_start` | date | First day of the month (UTC) |
| `metric` | text | check in (`scheduled_posts`, `ai_credits`, `storage_bytes`, `x_spend_microusd`) |
| `value` | bigint | not null default 0 |

Primary key: (`workspace_id`, `period_start`, `metric`). Updated only by the functions `private.increment_usage(...)` (a negative amount gives back credits or releases storage; the value never goes below zero) and `private.consume_ai_credits(...)`. Members can read their own workspace rows.

### 4.29 `rate_limit_counters` (supporting, server-only)

| Column | Type | Constraints / notes |
|---|---|---|
| `key` | text | For example `ai:<workspace_id>`, `login-ip:<hash>` |
| `window_start` | timestamptz | Start of the fixed window |
| `count` | integer | not null default 0 |

Primary key: (`key`, `window_start`). Used through `private.check_rate_limit(key, max_count, window_seconds)` which does one atomic `insert ... on conflict do update ... returning`. RLS enabled, no policies. Old rows are deleted by the cleanup job.

### 4.30 `private.job_heartbeats` (supporting, server-only)

Lives in the `private` schema, so it is not reachable through the Data API at all.

| Column | Type | Constraints / notes |
|---|---|---|
| `id` | uuid | PK |
| `job_name` | text | not null. For example `publish`, `sync-analytics` |
| `run_id` | uuid | not null |
| `started_at` | timestamptz | not null default now() |
| `finished_at` | timestamptz | |
| `status` | text | not null default `'running'`. check in (`running`, `succeeded`, `failed`) |
| `stats` | jsonb | not null default `'{}'`. Counts: claimed, succeeded, failed |
| `error_message` | text | |

Index: (`job_name`, `started_at desc`). Admin health views read it through a `security definer` function that returns only the latest run per job. Rows older than 14 days are deleted by the cleanup job.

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
revoke all on schema private from anon, authenticated;
grant usage on schema private to authenticated;   -- so policies can call the helpers

-- Workspaces the current user belongs to
create or replace function private.user_workspace_ids()
returns setof uuid
language sql stable security definer
set search_path = ''
as $$
  select wm.workspace_id
  from public.workspace_members wm
  where wm.user_id = (select auth.uid())
    and wm.status = 'active';
$$;

-- Workspaces where the current user has one of the given roles
create or replace function private.user_workspace_ids_with_role(allowed_roles text[])
returns setof uuid
language sql stable security definer
set search_path = ''
as $$
  select wm.workspace_id
  from public.workspace_members wm
  where wm.user_id = (select auth.uid())
    and wm.status = 'active'
    and wm.role = any (allowed_roles);
$$;
```

Why `security definer` helpers: a policy on `workspace_members` that queries `workspace_members` would recurse. The helpers run with the owner's rights, are fixed to an empty `search_path`, and live in a schema the Data API does not expose.

## 6. Row Level Security

### 6.1 Rules for every policy

These follow the Supabase RLS performance guide.

1. `alter table ... enable row level security` on every `public` table. The migration test fails if a table is missing it.
2. Every policy names its role: `to authenticated`. Nothing is granted to `anon`.
3. Wrap auth functions: `(select auth.uid())`, never bare `auth.uid()`.
4. No joins inside policies. Compare the row's `workspace_id` to a set: `workspace_id in (select private.user_workspace_ids())`.
5. Index every column used in a policy (`workspace_id`, `user_id`).
6. Separate policies per operation (`select`, `insert`, `update`, `delete`). `update` policies have both `using` and `with check`.
7. Queries in application code still add an explicit `.eq('workspace_id', id)` filter. RLS is the safety net, not the filter.
8. Views are created with `security_invoker = true`.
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

create policy "posts_update_writers"
on public.posts for update to authenticated
using (
  workspace_id in (select private.user_workspace_ids_with_role(array['owner','admin','editor']))
  or (
    author_id = (select auth.uid())
    and workspace_id in (select private.user_workspace_ids_with_role(array['contributor']))
  )
)
with check ( workspace_id in (select private.user_workspace_ids()) );

create policy "posts_delete_publishers"
on public.posts for delete to authenticated
using ( workspace_id in (select private.user_workspace_ids_with_role(array['owner','admin','editor'])) );
```

RLS decides **which rows**. Rules about **which state changes** are allowed (for example "a contributor cannot set status to `scheduled`") are enforced in Server Actions and, for the critical ones, by database functions (section 8).

### 6.4 Policy matrix

"Server" means only server code with the secret key writes this table; there is no browser policy for that operation.

| Table | Select | Insert | Update | Delete |
|---|---|---|---|---|
| `profiles` | Own row; plus profiles of people who share a workspace (through a `security definer` function returning name and avatar only) | Trigger only | Own row | — (cascade from auth) |
| `subscription_plans` | All authenticated, `is_active` rows | Server | Server | Server |
| `workspaces` | members | Function `create_workspace` only | admins (billing columns: Server) | Owner, through function `delete_workspace` |
| `workspace_members` | members of the same workspace | Server (invitation acceptance) | admins, through function `set_member_role` | admins (function `remove_member`); self (leave) |
| `workspace_invitations` | admins | admins | admins (revoke) | admins |
| `social_accounts` | members | Server (OAuth callback) | admins: `display_name` only; rest Server | admins (disconnect goes through a Server Action that also revokes the token) |
| `social_account_credentials` | **none** | Server | Server | Server |
| `oauth_states` | **none** | Server | Server | Server |
| `media_assets` | members | writers | writers (own uploads), publishers (all) | publishers; writers (own) |
| `posts` | members | writers | publishers; contributor (own, while `draft` or `pending_approval`) | publishers; contributor (own drafts) |
| `post_variants` | members | writers | Same rule as parent post; result columns Server | Same rule as parent post |
| `post_media` | members | writers | writers | writers |
| `scheduled_posts` | members | Function `schedule_post` only | Functions `reschedule_post`, `cancel_scheduled_post`; worker fields Server | — |
| `publishing_attempts` | members | Server | Server | — |
| `comments` | members | Server (sync, reply) | publishers: `status`, `assigned_to` | — |
| `conversations` | members | Server | publishers: `status`, `assigned_to`, `unread_count` | — |
| `messages` | members | Server | Server | — |
| `automation_workflows` | members | admins | admins | admins |
| `automation_runs` | members | Server | Server | — |
| `ai_generations` | members | Server | — | — |
| `ai_reply_suggestions` | members | Server | publishers (review fields, through Server Action) | — |
| `analytics_snapshots` | members | Server | Server | — |
| `prediction_models` | members | Server | Server | — |
| `prediction_results` | members | Server | Server | — |
| `notifications` | Own rows (`user_id = (select auth.uid())`) | Server | Own rows: `read_at` only | Own rows |
| `activity_logs` | admins | Server | **never** | **never** |
| `webhook_events` | **none** | Server | Server | Server |
| `usage_counters` | members | Server | Server | — |
| `rate_limit_counters` | **none** | Server | Server | Server |

Column-level limits ("`read_at` only") are implemented with column grants: `revoke update on table ... from authenticated; grant update (read_at) on table ... to authenticated;`.

### 6.5 Storage policies

Bucket `media`: private. Object path: `<workspace_id>/<asset_id>/<file_name>`.

```sql
create policy "media_select_members"
on storage.objects for select to authenticated
using (
  bucket_id = 'media'
  and ((storage.foldername(name))[1])::uuid in (select private.user_workspace_ids())
);

create policy "media_insert_writers"
on storage.objects for insert to authenticated
with check (
  bucket_id = 'media'
  and ((storage.foldername(name))[1])::uuid in
      (select private.user_workspace_ids_with_role(array['owner','admin','editor','contributor']))
);

create policy "media_delete_publishers"
on storage.objects for delete to authenticated
using (
  bucket_id = 'media'
  and ((storage.foldername(name))[1])::uuid in
      (select private.user_workspace_ids_with_role(array['owner','admin','editor']))
);
```

Bucket `avatars`: public read, write only to `<user_id>/...` by that user. Bucket limits (file size, allowed MIME types) are set on the bucket itself.

### 6.6 Realtime

Notifications and inbox updates use **Realtime Broadcast** on private channels (`workspace:<id>:inbox`, `user:<id>:notifications`) with RLS on `realtime.messages`, fed by database triggers that call `realtime.broadcast_changes()`. This is the method Supabase recommends for scale and security. Postgres Changes is not used.

## 7. Secure OAuth credential storage

**Decision: application-layer encryption (AES-256-GCM) with the key held in Vercel, ciphertext stored in a server-only table.**

| Step | Detail |
|---|---|
| Key | `TOKEN_ENCRYPTION_KEYS` environment variable (Vercel "Secret" type): a JSON map of version → 32-byte base64 key, for example `{"1":"…"}`. `TOKEN_ENCRYPTION_ACTIVE_VERSION` names the key used for new writes. |
| Encrypt | `src/lib/security/encryption.ts` (`server-only`). Node `crypto.createCipheriv('aes-256-gcm')`, random 12-byte IV per value, additional authenticated data = `social_account_id` (so a ciphertext copied to another row will not decrypt). |
| Store | `v<version>.<iv>.<tag>.<ciphertext>` in `social_account_credentials`. |
| Read | Only inside `src/lib/social/oauth/tokens.ts`, using the admin client (`SUPABASE_SECRET_KEY`). Decrypted values exist only in memory for the length of one request. |
| Never | In the browser, in logs, in `activity_logs`, in `publishing_attempts`, in error messages, in `NEXT_PUBLIC_*` variables. |
| Rotation | Add a new key version, switch the active version, run a re-encrypt job, then remove the old key. |
| Access control | RLS enabled with no policies, plus `revoke all ... from anon, authenticated`. The table is not readable with the publishable key under any login. |
| Disconnect | Call the platform's revoke endpoint when one exists, then delete the credentials row. The `social_accounts` row stays with status `disconnected` so post history keeps its account name. |

Why not Supabase Vault for these tokens: Vault keeps the key next to the data inside the same database, and anyone who can read `vault.decrypted_secrets` sees plaintext. With application-layer encryption a database dump alone is not enough to use the tokens. Vault **is** used for the one secret the database itself needs: the cron shared secret (`PROJECT_ARCHITECTURE.md`, scheduling section). `pgsodium` is not used; Supabase has announced its deprecation.

## 8. Database functions for critical state changes

These are `security definer` functions in `public` (callable through `rpc`) that check the caller's role inside the function and keep multi-row changes in one transaction.

| Function | Who may call | What it does |
|---|---|---|
| `create_workspace(name, slug, timezone)` | Any authenticated user | Inserts workspace (free plan) + owner membership |
| `accept_invitation(token)` | Authenticated user whose email matches | Marks invitation accepted, inserts membership |
| `set_member_role(member_id, role)` | admins (owner role can only be transferred by the owner) | Changes role, writes `activity_logs` |
| `create_post_with_variants(workspace_id, payload)` | writers | Inserts the post, its variants and media links in one transaction |
| `update_post_with_variants(post_id, payload, expected_updated_at)` | publishers; contributors for their own post while `draft` / `pending_approval` | Saves post row, variants and media in one transaction. Same payload as creation. `CONFLICT` / `stale_version` when `expected_updated_at` is not the row's `updated_at`; the accounts of a scheduled post cannot change. Returns the new `updated_at` |
| `reject_post(post_id, reason)` | publishers | `pending_approval` → `draft`, stores `rejection_reason`, `rejected_by`, `rejected_at` |
| `dashboard_summary(workspace_id)`, `analytics_timeseries(workspace_id, from, to, account_ids)` | members | Read-only aggregations (`security invoker`, so RLS applies) |
| `analytics_top_posts(workspace_id, from, to, account_ids, limit)` | members | Ranks every post published in the range by the interactions of its newest snapshot (`security invoker`). Returns `{ published_count, unmeasured_count, posts }`, or null for a non-member |
| `schedule_post(post_id, scheduled_at, timezone)` | publishers; or system after approval | Validates state and plan limit, sets post and variants to `scheduled`, inserts `scheduled_posts` rows |
| `reschedule_post(post_id, scheduled_at, timezone)` | publishers | Updates jobs that are still `pending` |
| `cancel_scheduled_post(post_id)` | publishers | Cancels `pending` / `retry_wait` jobs. A job already `processing` cannot be cancelled |

Worker-only functions live in `private` and are called with the secret key:

| Function | What it does |
|---|---|
| `private.claim_due_publish_jobs(batch_size, worker_id, lock_seconds)` | Atomically claims due jobs with `for update skip locked` (see architecture doc) |
| `private.claim_automation_runs(batch_size, worker_id)` | Same pattern for queued automation runs |
| `private.complete_publish_job(...)`, `private.fail_publish_job(...)` | Close a job and update variant and post status in one transaction |
| `private.recompute_post_status(post_id)` | Derives `posts.status` from its variants |
| `private.increment_usage(workspace_id, metric, amount)` | Atomic counter update, returns the new value |
| `private.consume_ai_credits(workspace_id, amount, limit)` | Locks this month's `ai_credits` counter, checks the limit (null = unlimited) and consumes in one step. Returns `{ allowed, used, limit, remaining }` |
| `private.ensure_conversation(workspace_id, social_account_id, external_conversation_id, participant_external_id, participant_name, participant_avatar_url)` | Atomic insert-or-get of a conversation; upgrades a synthetic thread id to the real one. Returns `(conversation_id, created)` |
| `private.ingest_message(workspace_id, conversation_id, external_message_id, direction, message_type, platform_created_at, preview, body, attachments, reply_window_expires_at, sender_type, sent_by)` | Stores a message once and moves `unread_count` / `last_message_*` in the same transaction; the preview never moves backwards. Returns `(message_id, inserted)` |
| `private.promote_prediction_model(model_id)` | Retires the active model of the same account and type and activates this one, in one transaction |
| `private.check_rate_limit(key, max_count, window_seconds)` | Returns allowed / not allowed |

Functions in `private` are reached from the server through thin `public` wrappers that are executable **only** by `service_role` (`revoke execute ... from public, anon, authenticated`).

## 9. Migrations

Migrations are plain SQL files in `supabase/migrations/`, created with `supabase migration new <name>`, committed to Git, and applied by CI (`supabase db push`). Nobody edits the production schema by hand.

| Order | File (timestamp prefix omitted) | Content | Phase |
|---|---|---|---|
| 1 | `extensions_and_private_schema.sql` | `private` schema, `pg_cron`, `pg_net`, `set_updated_at()` | 3 |
| 2 | `profiles_and_plans.sql` | `profiles`, `subscription_plans`, new-user trigger | 2 |
| 3 | `workspaces_and_members.sql` | `workspaces`, `workspace_members`, `workspace_invitations`, helper functions, workspace functions | 2 |
| 4 | `rls_core.sql` | RLS and policies for the tables above | 2 |
| 5 | `activity_logs_and_notifications.sql` | Both tables, immutability trigger, policies | 3 |
| 6 | `rate_limit_and_usage.sql` | `rate_limit_counters`, `usage_counters`, functions | 3 |
| 7 | `social_accounts.sql` | `social_accounts`, `social_account_credentials`, `oauth_states`, policies | 4 |
| 8 | `media.sql` | `media_assets`, storage buckets and storage policies | 6 |
| 9 | `posts.sql` | `posts`, `post_variants`, `post_media`, policies | 6 |
| 10 | `scheduling.sql` | `scheduled_posts`, `publishing_attempts`, claim/complete/fail functions, schedule functions | 7 |
| 11 | `cron_jobs.sql` | `pg_cron` schedules that call the app (reads URL and secret from Vault) | 7 |
| 12 | `engagement.sql` | `comments`, `conversations`, `messages`, `webhook_events`, realtime triggers | 8 |
| 13 | `ai.sql` | `ai_generations`, `ai_reply_suggestions` | 9 |
| 14 | `automations.sql` | `automation_workflows`, `automation_runs` | 10 |
| 15 | `analytics_and_predictions.sql` | `analytics_snapshots`, `prediction_models`, `prediction_results` | 11 |
| 16 | `retention_cleanup.sql` | `run_retention_cleanup()` for the cleanup job | — |
| 17 | `followups.sql` | Conversation uniqueness per participant, `ensure_conversation`, `ingest_message`, user-update guard for comments and conversations, engagement indexes, sync and webhook retry columns, `promote_prediction_model`, `consume_ai_credits`, provider facts on `ai_generations`, `update_post_with_variants`, `reject_post` and the rejection columns, `analytics_top_posts` | — |

Rules:
- One purpose per migration. Never edit a migration that has been applied to a shared environment; write a new one.
- Every migration that creates a table also enables RLS and adds its policies in the same file.
- Destructive changes (drop column, drop table) are done in two releases: stop using it first, drop it in a later release.
- After every schema change: `supabase gen types typescript --local > src/types/database.types.ts` and commit the result. CI fails if the generated file differs.
- `supabase/seed.sql` holds local-only data: plans, two demo workspaces, users for each role. It contains no real credentials.

## 10. Data retention

| Data | Kept for | Removed by |
|---|---|---|
| `oauth_states` | 1 day | Cleanup job |
| `rate_limit_counters` | 1 day | Cleanup job |
| `webhook_events` | 30 days | Cleanup job |
| `cron.job_run_details`, `net._http_response` | 7 days (pg_net keeps responses 6 hours by itself) | Cleanup job |
| Soft-deleted `media_assets` and their files | 30 days | Cleanup job |
| `publishing_attempts`, `automation_runs` | 12 months | Cleanup job |
| `activity_logs` | 24 months | Cleanup job |
| Deleted workspace | 30 days soft-deleted, then hard-deleted with all rows and files | Cleanup job |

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
