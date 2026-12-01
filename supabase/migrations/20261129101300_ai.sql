-- 13 ai
-- ai_generations (record of each AI call) and ai_reply_suggestions (the
-- human-approval queue for AI-written replies).

-- ---------------------------------------------------------------------------
-- ai_generations (append-only)
-- ---------------------------------------------------------------------------
create table public.ai_generations (
  id             uuid primary key default gen_random_uuid(),
  workspace_id   uuid not null references public.workspaces (id) on delete cascade,
  -- Null for automation.
  user_id        uuid references public.profiles (id) on delete set null,
  kind           text not null check (kind in (
                   'caption', 'hashtags', 'rewrite', 'repurpose', 'ideas', 'campaign', 'reply', 'sentiment')),
  provider       text not null,
  model          text not null,
  prompt_version text not null,
  input          jsonb not null,
  output         jsonb,
  input_tokens   integer,
  output_tokens  integer,
  credits_used   integer not null default 1 check (credits_used >= 0),
  status         text not null check (status in ('succeeded', 'failed', 'blocked')),
  error_message  text,
  created_at     timestamptz not null default now()
);

create index ai_generations_workspace_created_idx on public.ai_generations (workspace_id, created_at desc);
create index ai_generations_user_id_idx on public.ai_generations (user_id);

alter table public.ai_generations enable row level security;

revoke all on table public.ai_generations from anon, authenticated;
grant select on table public.ai_generations to authenticated;
grant all on table public.ai_generations to service_role;

create policy "ai_generations_select_members"
on public.ai_generations for select to authenticated
using ( workspace_id in (select private.user_workspace_ids()) );

-- posts.ai_generation_id was created in 09 without its foreign key.
alter table public.posts
  add constraint posts_ai_generation_id_fkey
  foreign key (ai_generation_id) references public.ai_generations (id) on delete set null;

-- A user-session insert into posts may only point at a generation of the same
-- workspace (the RPC checks this itself).
create or replace function private.posts_check_ai_generation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.ai_generation_id is not null and not exists (
    select 1 from public.ai_generations g
    where g.id = new.ai_generation_id and g.workspace_id = new.workspace_id
  ) then
    raise exception 'VALIDATION' using errcode = '23503', detail = 'ai_generation_not_in_workspace';
  end if;
  return new;
end;
$$;

revoke execute on function private.posts_check_ai_generation() from public, anon, authenticated;

create trigger posts_check_ai_generation
before insert or update of ai_generation_id on public.posts
for each row execute function private.posts_check_ai_generation();

-- ---------------------------------------------------------------------------
-- ai_reply_suggestions
-- ---------------------------------------------------------------------------
create table public.ai_reply_suggestions (
  id                uuid primary key default gen_random_uuid(),
  workspace_id      uuid not null references public.workspaces (id) on delete cascade,
  target_type       text not null check (target_type in ('comment', 'message')),
  comment_id        uuid references public.comments (id) on delete cascade,
  conversation_id   uuid references public.conversations (id) on delete cascade,
  ai_generation_id  uuid references public.ai_generations (id) on delete set null,
  -- Foreign key to automation_runs is added in 14 (the table does not exist yet).
  automation_run_id uuid,
  suggested_text    text not null,
  final_text        text,
  status            text not null default 'pending_approval' check (status in (
                      'pending_approval', 'approved', 'rejected', 'sent', 'failed', 'expired')),
  reviewed_by       uuid references public.profiles (id) on delete set null,
  reviewed_at       timestamptz,
  sent_at           timestamptz,
  expires_at        timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  -- Exactly one target, matching target_type.
  constraint ai_reply_suggestions_target_check check (
    (target_type = 'comment' and comment_id is not null and conversation_id is null)
    or (target_type = 'message' and conversation_id is not null and comment_id is null)
  )
);

create index ai_reply_suggestions_workspace_status_created_idx
  on public.ai_reply_suggestions (workspace_id, status, created_at);
create index ai_reply_suggestions_comment_id_idx on public.ai_reply_suggestions (comment_id);
create index ai_reply_suggestions_conversation_id_idx on public.ai_reply_suggestions (conversation_id);
create index ai_reply_suggestions_ai_generation_id_idx on public.ai_reply_suggestions (ai_generation_id);
create index ai_reply_suggestions_automation_run_id_idx on public.ai_reply_suggestions (automation_run_id);
create index ai_reply_suggestions_reviewed_by_idx on public.ai_reply_suggestions (reviewed_by);
create index ai_reply_suggestions_expires_at_idx
  on public.ai_reply_suggestions (expires_at) where status = 'pending_approval';

alter table public.ai_reply_suggestions enable row level security;

create trigger ai_reply_suggestions_set_updated_at
before update on public.ai_reply_suggestions
for each row execute function public.set_updated_at();

-- Review with a user session: a publisher approves (optionally with edited
-- text) or rejects a pending suggestion. 'sent' / 'failed' / 'expired' are set
-- by the server after the adapter call.
create or replace function private.ai_reply_suggestions_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;

  if old.status <> 'pending_approval' or new.status not in ('pending_approval', 'approved', 'rejected') then
    raise exception 'FORBIDDEN' using errcode = '42501', detail = 'suggestion_status_transition';
  end if;

  if new.status in ('approved', 'rejected') then
    new.reviewed_by := (select auth.uid());
    new.reviewed_at := now();
  end if;
  return new;
end;
$$;

revoke execute on function private.ai_reply_suggestions_guard() from public, anon;
grant execute on function private.ai_reply_suggestions_guard() to authenticated;

create trigger ai_reply_suggestions_guard
before update on public.ai_reply_suggestions
for each row execute function private.ai_reply_suggestions_guard();

revoke all on table public.ai_reply_suggestions from anon, authenticated;
grant select on table public.ai_reply_suggestions to authenticated;
grant update (final_text, status) on table public.ai_reply_suggestions to authenticated;
grant all on table public.ai_reply_suggestions to service_role;

create policy "ai_reply_suggestions_select_members"
on public.ai_reply_suggestions for select to authenticated
using ( workspace_id in (select private.user_workspace_ids()) );

create policy "ai_reply_suggestions_update_publishers"
on public.ai_reply_suggestions for update to authenticated
using ( workspace_id in (select private.user_workspace_ids_with_role(array['owner', 'admin', 'editor'])) )
with check ( workspace_id in (select private.user_workspace_ids_with_role(array['owner', 'admin', 'editor'])) );
