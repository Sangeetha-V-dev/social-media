-- SocialFlow AI — LOCAL development seed. Runs after the migrations on
-- `supabase db reset`. Never run this against a hosted project.
--
-- Contains no real credentials: no platform tokens, no API keys. The connected
-- accounts below are mock rows without a social_account_credentials row.
--
-- Local-only sign-in (every user has the same password):
--   password: SocialFlow-Local-1!
--
--   workspace "acme"   (slug acme)          workspace "globex" (slug globex)
--   owner@acme.test        owner            owner@globex.test        owner
--   admin@acme.test        admin            admin@globex.test        admin
--   editor@acme.test       editor           editor@globex.test       editor
--   contributor@acme.test  contributor      contributor@globex.test  contributor
--   viewer@acme.test       viewer           viewer@globex.test       viewer
--
-- The globex users are the "second tenant" for cross-tenant checks.

-- ---------------------------------------------------------------------------
-- Plans (same rows as the data migration; safe to repeat)
-- ---------------------------------------------------------------------------
insert into public.subscription_plans
  (code, name, description, price_monthly_cents, price_yearly_cents, currency, limits, features, sort_order)
values
  (
    'free', 'Free', 'For trying SocialFlow AI with a small set of accounts.', 0, 0, 'USD',
    '{"max_social_accounts": 3, "max_members": 2, "max_scheduled_posts_per_month": 30, "ai_credits_per_month": 20, "storage_mb": 500, "max_automations": 1}'::jsonb,
    '{"approvals": false, "predictions": false, "inbox": true}'::jsonb,
    10
  ),
  (
    'pro', 'Pro', 'For small teams that publish every day.', 2900, 29000, 'USD',
    '{"max_social_accounts": 15, "max_members": 10, "max_scheduled_posts_per_month": 500, "ai_credits_per_month": 500, "storage_mb": 10240, "max_automations": 10}'::jsonb,
    '{"approvals": true, "predictions": true, "inbox": true}'::jsonb,
    20
  ),
  (
    'business', 'Business', 'For agencies and larger teams.', 9900, 99000, 'USD',
    '{"max_social_accounts": 50, "max_members": 50, "max_scheduled_posts_per_month": 5000, "ai_credits_per_month": 5000, "storage_mb": 102400, "max_automations": 50}'::jsonb,
    '{"approvals": true, "predictions": true, "inbox": true}'::jsonb,
    30
  )
on conflict (code) do nothing;

-- ---------------------------------------------------------------------------
-- Users (auth.users + auth.identities). The auth trigger creates the profiles.
-- ---------------------------------------------------------------------------
with seed_users (id, email, full_name) as (
  values
    ('a0000000-0000-4000-8000-000000000001'::uuid, 'owner@acme.test',         'Olivia Owner'),
    ('a0000000-0000-4000-8000-000000000002'::uuid, 'admin@acme.test',         'Adam Admin'),
    ('a0000000-0000-4000-8000-000000000003'::uuid, 'editor@acme.test',        'Erin Editor'),
    ('a0000000-0000-4000-8000-000000000004'::uuid, 'contributor@acme.test',   'Chris Contributor'),
    ('a0000000-0000-4000-8000-000000000005'::uuid, 'viewer@acme.test',        'Vera Viewer'),
    ('b0000000-0000-4000-8000-000000000001'::uuid, 'owner@globex.test',       'Omar Owner'),
    ('b0000000-0000-4000-8000-000000000002'::uuid, 'admin@globex.test',       'Anna Admin'),
    ('b0000000-0000-4000-8000-000000000003'::uuid, 'editor@globex.test',      'Eli Editor'),
    ('b0000000-0000-4000-8000-000000000004'::uuid, 'contributor@globex.test', 'Cara Contributor'),
    ('b0000000-0000-4000-8000-000000000005'::uuid, 'viewer@globex.test',      'Victor Viewer')
),
inserted_users as (
  insert into auth.users (
    instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
    confirmation_token, recovery_token, email_change_token_new, email_change
  )
  select
    '00000000-0000-0000-0000-000000000000'::uuid, su.id, 'authenticated', 'authenticated', su.email,
    extensions.crypt('SocialFlow-Local-1!', extensions.gen_salt('bf')), now(),
    '{"provider": "email", "providers": ["email"]}'::jsonb,
    jsonb_build_object('full_name', su.full_name),
    now(), now(), '', '', '', ''
  from seed_users su
  on conflict (id) do nothing
  returning id, email
)
insert into auth.identities (id, user_id, provider_id, provider, identity_data, last_sign_in_at, created_at, updated_at)
select
  gen_random_uuid(), iu.id, iu.id::text, 'email',
  jsonb_build_object('sub', iu.id::text, 'email', iu.email, 'email_verified', true, 'phone_verified', false),
  now(), now(), now()
from inserted_users iu;

update public.profiles
set onboarding_completed_at = now(), timezone = 'Europe/London'
where id in (
  select id from auth.users where email like '%@acme.test' or email like '%@globex.test'
);

-- ---------------------------------------------------------------------------
-- Workspaces and members
-- ---------------------------------------------------------------------------
insert into public.workspaces (id, name, slug, timezone, owner_id, plan_id, approval_required)
values
  (
    'aaaaaaaa-0000-4000-8000-000000000001', 'Acme Inc', 'acme', 'Europe/London',
    'a0000000-0000-4000-8000-000000000001',
    (select id from public.subscription_plans where code = 'pro'), true
  ),
  (
    'bbbbbbbb-0000-4000-8000-000000000001', 'Globex Corporation', 'globex', 'America/New_York',
    'b0000000-0000-4000-8000-000000000001',
    (select id from public.subscription_plans where code = 'free'), false
  )
on conflict (id) do nothing;

insert into public.workspace_members (workspace_id, user_id, role, invited_by)
values
  ('aaaaaaaa-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', 'owner',       null),
  ('aaaaaaaa-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000002', 'admin',       'a0000000-0000-4000-8000-000000000001'),
  ('aaaaaaaa-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000003', 'editor',      'a0000000-0000-4000-8000-000000000001'),
  ('aaaaaaaa-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000004', 'contributor', 'a0000000-0000-4000-8000-000000000002'),
  ('aaaaaaaa-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000005', 'viewer',      'a0000000-0000-4000-8000-000000000002'),
  ('bbbbbbbb-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000001', 'owner',       null),
  ('bbbbbbbb-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000002', 'admin',       'b0000000-0000-4000-8000-000000000001'),
  ('bbbbbbbb-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000003', 'editor',      'b0000000-0000-4000-8000-000000000001'),
  ('bbbbbbbb-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000004', 'contributor', 'b0000000-0000-4000-8000-000000000001'),
  ('bbbbbbbb-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000005', 'viewer',      'b0000000-0000-4000-8000-000000000001')
on conflict (workspace_id, user_id) do nothing;

update public.profiles p
set default_workspace_id = wm.workspace_id
from public.workspace_members wm
where wm.user_id = p.id and p.default_workspace_id is null;

-- ---------------------------------------------------------------------------
-- Mock connected accounts (no credentials rows: nothing can be published)
-- ---------------------------------------------------------------------------
insert into public.social_accounts
  (id, workspace_id, platform, account_type, external_account_id, display_name, username, status,
   granted_scopes, capabilities, connected_by)
values
  (
    'aaaaaaaa-0000-4000-8000-0000000000a1', 'aaaaaaaa-0000-4000-8000-000000000001',
    'facebook', 'page', 'mock-fb-page-acme', 'Acme (mock Facebook Page)', 'acme', 'active',
    array['pages_manage_posts', 'pages_read_engagement'],
    '{"publish": true, "comments": true, "insights": true}'::jsonb,
    'a0000000-0000-4000-8000-000000000001'
  ),
  (
    'aaaaaaaa-0000-4000-8000-0000000000a2', 'aaaaaaaa-0000-4000-8000-000000000001',
    'linkedin', 'organization', 'mock-li-org-acme', 'Acme (mock LinkedIn Page)', 'acme-inc', 'active',
    array['w_organization_social'],
    '{"publish": true, "comments": false, "insights": false}'::jsonb,
    'a0000000-0000-4000-8000-000000000002'
  ),
  (
    'aaaaaaaa-0000-4000-8000-0000000000a3', 'aaaaaaaa-0000-4000-8000-000000000001',
    'instagram', 'business', 'mock-ig-acme', 'Acme (mock Instagram, needs reconnect)', 'acme.official', 'needs_reauth',
    array['instagram_business_basic'],
    '{"publish": true, "comments": true, "insights": true}'::jsonb,
    'a0000000-0000-4000-8000-000000000001'
  ),
  (
    'bbbbbbbb-0000-4000-8000-0000000000b1', 'bbbbbbbb-0000-4000-8000-000000000001',
    'facebook', 'page', 'mock-fb-page-globex', 'Globex (mock Facebook Page)', 'globex', 'active',
    array['pages_manage_posts'],
    '{"publish": true, "comments": true, "insights": true}'::jsonb,
    'b0000000-0000-4000-8000-000000000001'
  )
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- Sample posts, one per main status
-- ---------------------------------------------------------------------------
insert into public.posts (id, workspace_id, author_id, title, content, status, scheduled_at, timezone, published_at)
values
  ('aaaaaaaa-0000-4000-8000-000000000101', 'aaaaaaaa-0000-4000-8000-000000000001',
   'a0000000-0000-4000-8000-000000000004', 'Draft idea', 'A first draft written by the contributor.',
   'draft', null, null, null),
  ('aaaaaaaa-0000-4000-8000-000000000102', 'aaaaaaaa-0000-4000-8000-000000000001',
   'a0000000-0000-4000-8000-000000000004', 'Waiting for review', 'Please review this before it goes out.',
   'pending_approval', now() + interval '2 days', 'Europe/London', null),
  ('aaaaaaaa-0000-4000-8000-000000000103', 'aaaaaaaa-0000-4000-8000-000000000001',
   'a0000000-0000-4000-8000-000000000003', 'Product update', 'Our spring update is scheduled for tomorrow.',
   'scheduled', now() + interval '7 days', 'Europe/London', null),
  ('aaaaaaaa-0000-4000-8000-000000000104', 'aaaaaaaa-0000-4000-8000-000000000001',
   'a0000000-0000-4000-8000-000000000003', 'Launch day', 'We are live. Thank you for your support.',
   'published', now() - interval '3 days', 'Europe/London', now() - interval '3 days'),
  ('aaaaaaaa-0000-4000-8000-000000000105', 'aaaaaaaa-0000-4000-8000-000000000001',
   'a0000000-0000-4000-8000-000000000002', 'Weekend offer', 'This one could not be published.',
   'failed', now() - interval '1 day', 'Europe/London', null),
  ('bbbbbbbb-0000-4000-8000-000000000101', 'bbbbbbbb-0000-4000-8000-000000000001',
   'b0000000-0000-4000-8000-000000000003', 'Globex draft', 'A draft that belongs to the other tenant.',
   'draft', null, null, null)
on conflict (id) do nothing;

insert into public.post_variants
  (id, workspace_id, post_id, social_account_id, platform, status, external_post_id, external_post_url,
   published_at, error_code, error_message)
values
  ('aaaaaaaa-0000-4000-8000-000000000201', 'aaaaaaaa-0000-4000-8000-000000000001',
   'aaaaaaaa-0000-4000-8000-000000000101', 'aaaaaaaa-0000-4000-8000-0000000000a1', 'facebook',
   'pending', null, null, null, null, null),
  ('aaaaaaaa-0000-4000-8000-000000000202', 'aaaaaaaa-0000-4000-8000-000000000001',
   'aaaaaaaa-0000-4000-8000-000000000102', 'aaaaaaaa-0000-4000-8000-0000000000a2', 'linkedin',
   'pending', null, null, null, null, null),
  ('aaaaaaaa-0000-4000-8000-000000000203', 'aaaaaaaa-0000-4000-8000-000000000001',
   'aaaaaaaa-0000-4000-8000-000000000103', 'aaaaaaaa-0000-4000-8000-0000000000a1', 'facebook',
   'scheduled', null, null, null, null, null),
  ('aaaaaaaa-0000-4000-8000-000000000204', 'aaaaaaaa-0000-4000-8000-000000000001',
   'aaaaaaaa-0000-4000-8000-000000000104', 'aaaaaaaa-0000-4000-8000-0000000000a1', 'facebook',
   'published', 'mock-fb-post-1', 'https://example.test/mock-fb-post-1', now() - interval '3 days', null, null),
  ('aaaaaaaa-0000-4000-8000-000000000205', 'aaaaaaaa-0000-4000-8000-000000000001',
   'aaaaaaaa-0000-4000-8000-000000000105', 'aaaaaaaa-0000-4000-8000-0000000000a2', 'linkedin',
   'failed', null, null, null, 'validation', 'Mock failure: the text was too long for this platform.'),
  ('bbbbbbbb-0000-4000-8000-000000000201', 'bbbbbbbb-0000-4000-8000-000000000001',
   'bbbbbbbb-0000-4000-8000-000000000101', 'bbbbbbbb-0000-4000-8000-0000000000b1', 'facebook',
   'pending', null, null, null, null, null)
on conflict (id) do nothing;

insert into public.scheduled_posts
  (id, workspace_id, post_id, post_variant_id, social_account_id, scheduled_at, timezone, status,
   attempt_count, next_attempt_at, last_error_category, last_error_message, completed_at, created_by)
values
  ('aaaaaaaa-0000-4000-8000-000000000303', 'aaaaaaaa-0000-4000-8000-000000000001',
   'aaaaaaaa-0000-4000-8000-000000000103', 'aaaaaaaa-0000-4000-8000-000000000203',
   'aaaaaaaa-0000-4000-8000-0000000000a1', now() + interval '7 days', 'Europe/London', 'pending',
   0, now() + interval '7 days', null, null, null, 'a0000000-0000-4000-8000-000000000003'),
  ('aaaaaaaa-0000-4000-8000-000000000304', 'aaaaaaaa-0000-4000-8000-000000000001',
   'aaaaaaaa-0000-4000-8000-000000000104', 'aaaaaaaa-0000-4000-8000-000000000204',
   'aaaaaaaa-0000-4000-8000-0000000000a1', now() - interval '3 days', 'Europe/London', 'completed',
   1, now() - interval '3 days', null, null, now() - interval '3 days', 'a0000000-0000-4000-8000-000000000003'),
  ('aaaaaaaa-0000-4000-8000-000000000305', 'aaaaaaaa-0000-4000-8000-000000000001',
   'aaaaaaaa-0000-4000-8000-000000000105', 'aaaaaaaa-0000-4000-8000-000000000205',
   'aaaaaaaa-0000-4000-8000-0000000000a2', now() - interval '1 day', 'Europe/London', 'failed',
   1, now() - interval '1 day', 'validation', 'Mock failure: the text was too long for this platform.',
   now() - interval '1 day', 'a0000000-0000-4000-8000-000000000002')
on conflict (id) do nothing;

insert into public.publishing_attempts
  (workspace_id, scheduled_post_id, post_variant_id, social_account_id, attempt_number, trigger, status,
   started_at, finished_at, duration_ms, http_status, error_category, error_message, external_post_id)
values
  ('aaaaaaaa-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000304',
   'aaaaaaaa-0000-4000-8000-000000000204', 'aaaaaaaa-0000-4000-8000-0000000000a1', 1, 'cron', 'succeeded',
   now() - interval '3 days', now() - interval '3 days' + interval '2 seconds', 2000, 200, null, null, 'mock-fb-post-1'),
  ('aaaaaaaa-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000305',
   'aaaaaaaa-0000-4000-8000-000000000205', 'aaaaaaaa-0000-4000-8000-0000000000a2', 1, 'cron', 'failed_permanent',
   now() - interval '1 day', now() - interval '1 day' + interval '1 second', 1000, 422, 'validation',
   'Mock failure: the text was too long for this platform.', null)
on conflict (scheduled_post_id, attempt_number) do nothing;

insert into public.notifications (workspace_id, user_id, type, severity, title, body, entity_type, entity_id, action_url, dedupe_key)
values
  ('aaaaaaaa-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000002', 'post_failed', 'error',
   'A post could not be published', 'Weekend offer failed on LinkedIn.', 'post',
   'aaaaaaaa-0000-4000-8000-000000000105', '/w/acme/posts/aaaaaaaa-0000-4000-8000-000000000105',
   'post_failed:aaaaaaaa-0000-4000-8000-000000000105'),
  ('aaaaaaaa-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000003', 'approval_requested', 'info',
   'A post is waiting for approval', 'Chris Contributor submitted "Waiting for review".', 'post',
   'aaaaaaaa-0000-4000-8000-000000000102', '/w/acme/posts/aaaaaaaa-0000-4000-8000-000000000102',
   'approval_requested:aaaaaaaa-0000-4000-8000-000000000102')
on conflict (user_id, dedupe_key) do nothing;

insert into public.usage_counters (workspace_id, period_start, metric, value)
values
  ('aaaaaaaa-0000-4000-8000-000000000001', (date_trunc('month', now() at time zone 'UTC'))::date, 'scheduled_posts', 3)
on conflict (workspace_id, period_start, metric) do nothing;
