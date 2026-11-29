-- 07 social_accounts
-- Connected accounts (public details), their encrypted credentials
-- (server-only) and OAuth state records (server-only).

-- ---------------------------------------------------------------------------
-- social_accounts: safe to read from the browser. No token columns.
-- ---------------------------------------------------------------------------
create table public.social_accounts (
  id                  uuid primary key default gen_random_uuid(),
  workspace_id        uuid not null references public.workspaces (id) on delete cascade,
  platform            text not null check (platform in (
                        'instagram', 'facebook', 'linkedin', 'youtube', 'x', 'threads',
                        'pinterest', 'whatsapp', 'telegram', 'reddit')),
  account_type        text not null check (account_type in (
                        'page', 'business', 'creator', 'profile', 'organization', 'channel',
                        'bot', 'phone_number', 'user')),
  external_account_id text not null,
  display_name        text not null,
  username            text,
  avatar_url          text,
  profile_url         text,
  status              text not null default 'active' check (status in (
                        'active', 'expiring_soon', 'needs_reauth', 'disconnected', 'error')),
  granted_scopes      text[] not null default '{}'::text[],
  capabilities        jsonb not null default '{}'::jsonb,
  metadata            jsonb not null default '{}'::jsonb,
  token_expires_at    timestamptz,
  connected_by        uuid references public.profiles (id) on delete set null,
  last_synced_at      timestamptz,
  last_error          text,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  constraint social_accounts_workspace_platform_external_key
    unique (workspace_id, platform, external_account_id),
  -- Target for composite foreign keys: a child row can only point at an
  -- account of its own workspace.
  constraint social_accounts_workspace_id_id_key unique (workspace_id, id)
);

create index social_accounts_workspace_status_idx on public.social_accounts (workspace_id, status);
create index social_accounts_status_token_expires_idx on public.social_accounts (status, token_expires_at);
create index social_accounts_connected_by_idx on public.social_accounts (connected_by);
-- Webhook routing: find the account by the platform's id.
create index social_accounts_platform_external_idx on public.social_accounts (platform, external_account_id);

alter table public.social_accounts enable row level security;

create trigger social_accounts_set_updated_at
before update on public.social_accounts
for each row execute function public.set_updated_at();

revoke all on table public.social_accounts from anon, authenticated;
grant select, delete on table public.social_accounts to authenticated;
grant update (display_name) on table public.social_accounts to authenticated;
grant all on table public.social_accounts to service_role;

create policy "social_accounts_select_members"
on public.social_accounts for select to authenticated
using ( workspace_id in (select private.user_workspace_ids()) );

create policy "social_accounts_update_admins"
on public.social_accounts for update to authenticated
using ( workspace_id in (select private.user_workspace_ids_with_role(array['owner', 'admin'])) )
with check ( workspace_id in (select private.user_workspace_ids_with_role(array['owner', 'admin'])) );

create policy "social_accounts_delete_admins"
on public.social_accounts for delete to authenticated
using ( workspace_id in (select private.user_workspace_ids_with_role(array['owner', 'admin'])) );

-- ---------------------------------------------------------------------------
-- social_account_credentials (server-only)
-- Ciphertext format: v<key_version>.<iv>.<auth_tag>.<ciphertext>, base64url
-- parts, AES-256-GCM, additional authenticated data = social_account_id.
-- Encryption and decryption happen only in the application
-- (src/lib/security/encryption.ts, src/lib/social/oauth/tokens.ts).
-- ---------------------------------------------------------------------------
create table public.social_account_credentials (
  social_account_id        uuid primary key,
  workspace_id             uuid not null references public.workspaces (id) on delete cascade,
  access_token_ciphertext  text not null
    check (access_token_ciphertext ~ '^v[0-9]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
  refresh_token_ciphertext text
    check (refresh_token_ciphertext is null
           or refresh_token_ciphertext ~ '^v[0-9]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
  token_type               text,
  key_version              integer not null check (key_version > 0),
  access_token_expires_at  timestamptz,
  refresh_token_expires_at timestamptz,
  last_refreshed_at        timestamptz,
  refresh_failure_count    integer not null default 0,
  refresh_locked_until     timestamptz,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now(),
  constraint social_account_credentials_account_fkey
    foreign key (workspace_id, social_account_id)
    references public.social_accounts (workspace_id, id) on delete cascade
);

create index social_account_credentials_workspace_id_idx on public.social_account_credentials (workspace_id);
create index social_account_credentials_access_expires_idx
  on public.social_account_credentials (access_token_expires_at);

alter table public.social_account_credentials enable row level security;

create trigger social_account_credentials_set_updated_at
before update on public.social_account_credentials
for each row execute function public.set_updated_at();

-- No policies, no grants: unreadable with the publishable key under any login.
revoke all on table public.social_account_credentials from anon, authenticated;
grant all on table public.social_account_credentials to service_role;

-- ---------------------------------------------------------------------------
-- oauth_states (server-only): single-use state, bound to user and workspace.
-- ---------------------------------------------------------------------------
create table public.oauth_states (
  id                         uuid primary key default gen_random_uuid(),
  -- Lower-case hex SHA-256 of the state value.
  state_hash                 text not null unique,
  workspace_id               uuid not null references public.workspaces (id) on delete cascade,
  user_id                    uuid not null references public.profiles (id) on delete cascade,
  platform                   text not null,
  code_verifier_ciphertext   text,
  redirect_to                text check (redirect_to is null or (redirect_to like '/%' and redirect_to not like '//%')),
  pending_payload_ciphertext text,
  expires_at                 timestamptz not null default (now() + interval '10 minutes'),
  consumed_at                timestamptz,
  created_at                 timestamptz not null default now(),
  updated_at                 timestamptz not null default now()
);

create index oauth_states_workspace_id_idx on public.oauth_states (workspace_id);
create index oauth_states_user_id_idx on public.oauth_states (user_id);
create index oauth_states_expires_at_idx on public.oauth_states (expires_at);

alter table public.oauth_states enable row level security;

create trigger oauth_states_set_updated_at
before update on public.oauth_states
for each row execute function public.set_updated_at();

revoke all on table public.oauth_states from anon, authenticated;
grant all on table public.oauth_states to service_role;
