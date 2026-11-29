-- 02 profiles_and_plans
-- profiles (one row per auth user), subscription_plans (catalogue), the
-- new-user trigger, and the plan catalogue data.
-- Policies and grants for both tables are in 04 rls_core. RLS is enabled here
-- so the tables are closed from the moment they exist.

-- ---------------------------------------------------------------------------
-- subscription_plans
-- ---------------------------------------------------------------------------
create table public.subscription_plans (
  id                  uuid primary key default gen_random_uuid(),
  code                text not null unique,
  name                text not null,
  description         text,
  price_monthly_cents integer not null default 0 check (price_monthly_cents >= 0),
  price_yearly_cents  integer not null default 0 check (price_yearly_cents >= 0),
  currency            text not null default 'USD',
  limits              jsonb not null,
  features            jsonb not null default '{}'::jsonb,
  billing_price_ids   jsonb,
  is_active           boolean not null default true,
  sort_order          integer not null default 0,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

alter table public.subscription_plans enable row level security;

create trigger subscription_plans_set_updated_at
before update on public.subscription_plans
for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- profiles
-- ---------------------------------------------------------------------------
create table public.profiles (
  id                      uuid primary key references auth.users (id) on delete cascade,
  full_name               text,
  avatar_url              text,
  timezone                text not null default 'UTC',
  locale                  text not null default 'en',
  theme                   text not null default 'system' check (theme in ('light', 'dark', 'system')),
  -- Foreign key to workspaces is added in 03 (the table does not exist yet).
  default_workspace_id    uuid,
  notification_settings   jsonb not null default '{}'::jsonb,
  onboarding_completed_at timestamptz,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now()
);

alter table public.profiles enable row level security;

create trigger profiles_set_updated_at
before update on public.profiles
for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- New-user trigger: every auth user gets a profile row.
-- Email is not copied; it stays in auth.users.
-- ---------------------------------------------------------------------------
create or replace function private.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, full_name, avatar_url)
  values (
    new.id,
    nullif(left(trim(coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name', '')), 120), ''),
    nullif(new.raw_user_meta_data ->> 'avatar_url', '')
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

revoke execute on function private.handle_new_user() from public, anon, authenticated;

create trigger on_auth_user_created
after insert on auth.users
for each row execute function private.handle_new_user();

-- ---------------------------------------------------------------------------
-- Plan catalogue (data migration). Limits are placeholders until pricing is
-- decided; a null limit means "no limit". supabase/seed.sql repeats the same
-- rows for the local stack.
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
