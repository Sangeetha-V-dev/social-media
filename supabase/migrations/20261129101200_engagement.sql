-- 12 engagement
-- comments, conversations, messages, the webhook inbox (server-only) and the
-- Realtime triggers for the inbox channel.

-- ---------------------------------------------------------------------------
-- comments
-- ---------------------------------------------------------------------------
create table public.comments (
  id                  uuid primary key default gen_random_uuid(),
  workspace_id        uuid not null references public.workspaces (id) on delete cascade,
  social_account_id   uuid not null,
  -- Null when the post was not made in SocialFlow.
  post_variant_id     uuid,
  platform            text not null,
  external_comment_id text not null,
  external_post_id    text not null,
  parent_comment_id   uuid references public.comments (id) on delete cascade,
  external_parent_id  text,
  direction           text not null check (direction in ('inbound', 'outbound')),
  author_external_id  text,
  author_name         text,
  author_avatar_url   text,
  body                text not null,
  status              text not null default 'new' check (status in ('new', 'read', 'replied', 'archived', 'deleted')),
  is_hidden           boolean not null default false,
  sentiment           text check (sentiment in ('positive', 'neutral', 'negative')),
  sentiment_score     numeric(4, 3) check (sentiment_score between -1 and 1),
  assigned_to         uuid references public.profiles (id) on delete set null,
  replied_by          uuid references public.profiles (id) on delete set null,
  platform_created_at timestamptz not null,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  -- De-duplication target for sync and webhook upserts.
  constraint comments_account_external_key unique (social_account_id, external_comment_id),
  constraint comments_social_account_fkey
    foreign key (workspace_id, social_account_id) references public.social_accounts (workspace_id, id) on delete cascade,
  constraint comments_post_variant_fkey
    foreign key (workspace_id, post_variant_id) references public.post_variants (workspace_id, id)
    on delete set null (post_variant_id)
);

create index comments_workspace_status_created_idx
  on public.comments (workspace_id, status, platform_created_at desc);
create index comments_post_variant_id_idx on public.comments (post_variant_id);
create index comments_parent_comment_id_idx on public.comments (parent_comment_id);
create index comments_assigned_to_idx on public.comments (assigned_to);
create index comments_replied_by_idx on public.comments (replied_by);

alter table public.comments enable row level security;

create trigger comments_set_updated_at
before update on public.comments
for each row execute function public.set_updated_at();

revoke all on table public.comments from anon, authenticated;
grant select on table public.comments to authenticated;
grant update (status, assigned_to) on table public.comments to authenticated;
grant all on table public.comments to service_role;

create policy "comments_select_members"
on public.comments for select to authenticated
using ( workspace_id in (select private.user_workspace_ids()) );

create policy "comments_update_publishers"
on public.comments for update to authenticated
using ( workspace_id in (select private.user_workspace_ids_with_role(array['owner', 'admin', 'editor'])) )
with check ( workspace_id in (select private.user_workspace_ids_with_role(array['owner', 'admin', 'editor'])) );

-- ---------------------------------------------------------------------------
-- conversations
-- ---------------------------------------------------------------------------
create table public.conversations (
  id                       uuid primary key default gen_random_uuid(),
  workspace_id             uuid not null references public.workspaces (id) on delete cascade,
  social_account_id        uuid not null,
  platform                 text not null,
  external_conversation_id text not null,
  participant_external_id  text,
  participant_name         text,
  participant_avatar_url   text,
  status                   text not null default 'open' check (status in ('open', 'pending', 'closed', 'spam')),
  unread_count             integer not null default 0 check (unread_count >= 0),
  last_message_at          timestamptz,
  last_message_preview     text check (char_length(last_message_preview) <= 140),
  last_inbound_at          timestamptz,
  reply_window_expires_at  timestamptz,
  assigned_to              uuid references public.profiles (id) on delete set null,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now(),
  constraint conversations_account_external_key unique (social_account_id, external_conversation_id),
  constraint conversations_workspace_id_id_key unique (workspace_id, id),
  constraint conversations_social_account_fkey
    foreign key (workspace_id, social_account_id) references public.social_accounts (workspace_id, id) on delete cascade
);

create index conversations_workspace_status_last_idx
  on public.conversations (workspace_id, status, last_message_at desc);
create index conversations_assigned_to_idx on public.conversations (assigned_to);

alter table public.conversations enable row level security;

create trigger conversations_set_updated_at
before update on public.conversations
for each row execute function public.set_updated_at();

revoke all on table public.conversations from anon, authenticated;
grant select on table public.conversations to authenticated;
grant update (status, assigned_to, unread_count) on table public.conversations to authenticated;
grant all on table public.conversations to service_role;

create policy "conversations_select_members"
on public.conversations for select to authenticated
using ( workspace_id in (select private.user_workspace_ids()) );

create policy "conversations_update_publishers"
on public.conversations for update to authenticated
using ( workspace_id in (select private.user_workspace_ids_with_role(array['owner', 'admin', 'editor'])) )
with check ( workspace_id in (select private.user_workspace_ids_with_role(array['owner', 'admin', 'editor'])) );

-- ---------------------------------------------------------------------------
-- messages
-- ---------------------------------------------------------------------------
create table public.messages (
  id                  uuid primary key default gen_random_uuid(),
  workspace_id        uuid not null references public.workspaces (id) on delete cascade,
  conversation_id     uuid not null,
  -- Null until the platform confirms an outbound message.
  external_message_id text,
  direction           text not null check (direction in ('inbound', 'outbound')),
  sender_type         text not null check (sender_type in ('contact', 'member', 'automation')),
  sent_by             uuid references public.profiles (id) on delete set null,
  message_type        text not null default 'text' check (message_type in (
                        'text', 'image', 'video', 'audio', 'file', 'template', 'system')),
  body                text,
  attachments         jsonb not null default '[]'::jsonb,
  status              text not null check (status in ('received', 'queued', 'sent', 'delivered', 'read', 'failed')),
  error_message       text,
  platform_created_at timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  -- NULL external ids are distinct, so unconfirmed outbound messages never collide.
  constraint messages_conversation_external_key unique (conversation_id, external_message_id),
  constraint messages_conversation_fkey
    foreign key (workspace_id, conversation_id) references public.conversations (workspace_id, id) on delete cascade
);

create index messages_conversation_created_idx on public.messages (conversation_id, created_at);
create index messages_workspace_id_idx on public.messages (workspace_id);
create index messages_sent_by_idx on public.messages (sent_by);

alter table public.messages enable row level security;

create trigger messages_set_updated_at
before update on public.messages
for each row execute function public.set_updated_at();

revoke all on table public.messages from anon, authenticated;
grant select on table public.messages to authenticated;
grant all on table public.messages to service_role;

create policy "messages_select_members"
on public.messages for select to authenticated
using ( workspace_id in (select private.user_workspace_ids()) );

-- ---------------------------------------------------------------------------
-- webhook_events (server-only inbox, for de-duplication and retry)
-- ---------------------------------------------------------------------------
create table public.webhook_events (
  id                uuid primary key default gen_random_uuid(),
  platform          text not null,
  -- Platform event id, or SHA-256 of the raw body when there is none.
  dedupe_key        text not null,
  workspace_id      uuid references public.workspaces (id) on delete cascade,
  social_account_id uuid references public.social_accounts (id) on delete cascade,
  payload           jsonb not null,
  status            text not null default 'received' check (status in ('received', 'processed', 'ignored', 'failed')),
  error_message     text,
  received_at       timestamptz not null default now(),
  processed_at      timestamptz,
  constraint webhook_events_platform_dedupe_key unique (platform, dedupe_key)
);

create index webhook_events_status_received_idx on public.webhook_events (status, received_at);
create index webhook_events_received_at_idx on public.webhook_events (received_at);
create index webhook_events_workspace_id_idx on public.webhook_events (workspace_id);
create index webhook_events_social_account_id_idx on public.webhook_events (social_account_id);

alter table public.webhook_events enable row level security;
-- No policies, no grants.
revoke all on table public.webhook_events from anon, authenticated;
grant all on table public.webhook_events to service_role;

-- ---------------------------------------------------------------------------
-- Realtime: workspace:<workspace_id>:inbox
-- ---------------------------------------------------------------------------
create or replace function private.inbox_broadcast()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_table_name = 'comments' then
    perform private.broadcast(
      'workspace:' || new.workspace_id::text || ':inbox',
      'comment.created',
      jsonb_build_object('id', new.id, 'social_account_id', new.social_account_id, 'status', new.status)
    );
  elsif tg_table_name = 'messages' then
    perform private.broadcast(
      'workspace:' || new.workspace_id::text || ':inbox',
      'message.created',
      jsonb_build_object('id', new.id, 'conversation_id', new.conversation_id, 'direction', new.direction)
    );
  else
    perform private.broadcast(
      'workspace:' || new.workspace_id::text || ':inbox',
      'conversation.updated',
      jsonb_build_object('id', new.id, 'status', new.status, 'unread_count', new.unread_count)
    );
  end if;
  return null;
end;
$$;

revoke execute on function private.inbox_broadcast() from public, anon, authenticated;

create trigger comments_broadcast_insert
after insert on public.comments
for each row execute function private.inbox_broadcast();

create trigger messages_broadcast_insert
after insert on public.messages
for each row execute function private.inbox_broadcast();

create trigger conversations_broadcast_change
after insert or update on public.conversations
for each row execute function private.inbox_broadcast();
