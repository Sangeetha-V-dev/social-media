-- 17 followups
-- Schema gaps reported by the feature teams, closed in one expand-only step:
--   1. engagement: one conversation per participant, atomic ensure_conversation
--      and ingest_message, a guard for user-session updates of comments and
--      conversations, list indexes, sync bookkeeping, webhook retry back-off
--   2. predictions: promote_prediction_model
--   3. AI: consume_ai_credits and provider facts on ai_generations
--   4. posts: update_post_with_variants, reject_post and the rejection columns
--   5. analytics: analytics_top_posts
-- Every new column is nullable or has a default, so the code that is deployed
-- now keeps working.

-- ===========================================================================
-- 1. Engagement
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- One conversation per participant and account.
-- Rows are keyed in two ways today: a webhook delivery knows only the person
-- and stores external_conversation_id = 'participant:<id>'; the sync job stores
-- the platform's thread id. Two deliveries racing each other could leave two
-- rows for one person. They are merged here (the row with a real thread id
-- wins, then the oldest) before the unique index is created.
-- ---------------------------------------------------------------------------
do $$
declare
  v_group record;
  v_keep  uuid;
begin
  for v_group in
    select c.social_account_id, c.participant_external_id
    from public.conversations c
    where c.participant_external_id is not null
    group by c.social_account_id, c.participant_external_id
    having count(*) > 1
  loop
    select c.id into v_keep
    from public.conversations c
    where c.social_account_id = v_group.social_account_id
      and c.participant_external_id = v_group.participant_external_id
    order by (c.external_conversation_id like 'participant:%'), c.created_at, c.id
    limit 1;

    -- The same platform message stored under several of the rows: keep one copy.
    delete from public.messages m
    where m.id in (
      select d.id
      from (
        select m2.id,
               row_number() over (
                 partition by m2.external_message_id
                 order by (m2.conversation_id <> v_keep), m2.created_at, m2.id
               ) as rn
        from public.messages m2
        join public.conversations c on c.id = m2.conversation_id
        where c.social_account_id = v_group.social_account_id
          and c.participant_external_id = v_group.participant_external_id
          and m2.external_message_id is not null
      ) d
      where d.rn > 1
    );

    update public.messages m
    set conversation_id = v_keep
    from public.conversations c
    where m.conversation_id = c.id
      and c.social_account_id = v_group.social_account_id
      and c.participant_external_id = v_group.participant_external_id
      and c.id <> v_keep;

    update public.ai_reply_suggestions s
    set conversation_id = v_keep
    from public.conversations c
    where s.conversation_id = c.id
      and c.social_account_id = v_group.social_account_id
      and c.participant_external_id = v_group.participant_external_id
      and c.id <> v_keep;

    update public.conversations k
    set unread_count            = g.unread_count,
        last_message_at         = g.last_message_at,
        last_message_preview    = g.last_message_preview,
        last_inbound_at         = g.last_inbound_at,
        reply_window_expires_at = g.reply_window_expires_at
    from (
      select
        sum(c.unread_count)::integer   as unread_count,
        max(c.last_message_at)         as last_message_at,
        (array_agg(c.last_message_preview order by c.last_message_at desc nulls last))[1] as last_message_preview,
        max(c.last_inbound_at)         as last_inbound_at,
        max(c.reply_window_expires_at) as reply_window_expires_at
      from public.conversations c
      where c.social_account_id = v_group.social_account_id
        and c.participant_external_id = v_group.participant_external_id
    ) g
    where k.id = v_keep;

    delete from public.conversations c
    where c.social_account_id = v_group.social_account_id
      and c.participant_external_id = v_group.participant_external_id
      and c.id <> v_keep;
  end loop;
end;
$$;

create unique index conversations_account_participant_key
  on public.conversations (social_account_id, participant_external_id)
  where participant_external_id is not null;

-- ---------------------------------------------------------------------------
-- Indexes for the comment list, the thread view and the sync cursors.
-- ---------------------------------------------------------------------------
-- Sync cursor: newest stored comment of an account (and of one post).
create index comments_account_post_created_idx
  on public.comments (social_account_id, external_post_id, platform_created_at desc);
-- Default comment list: inbound comments that still need attention, newest first.
create index comments_workspace_inbox_idx
  on public.comments (workspace_id, platform_created_at desc, id desc)
  where direction = 'inbound' and status in ('new', 'read', 'replied');
-- Thread view, newest first.
create index messages_conversation_platform_created_idx
  on public.messages (conversation_id, platform_created_at desc, created_at desc);
-- Sync cursor: newest message of an account.
create index conversations_account_last_message_idx
  on public.conversations (social_account_id, last_message_at desc);
-- Unread badge.
create index conversations_workspace_unread_idx
  on public.conversations (workspace_id)
  where unread_count > 0;

-- ---------------------------------------------------------------------------
-- Sync bookkeeping: when engagement was last read successfully and when it was
-- last tried. The job orders by the attempt, so an account that keeps failing
-- no longer stays at the front of every run.
-- ---------------------------------------------------------------------------
alter table public.social_accounts
  add column engagement_synced_at         timestamptz,
  add column engagement_sync_attempted_at timestamptz;

create index social_accounts_engagement_attempt_idx
  on public.social_accounts (engagement_sync_attempted_at asc nulls first, id);

-- ---------------------------------------------------------------------------
-- Webhook retry back-off: how often an event failed and when it may be tried
-- again. next_attempt_at null = as soon as the job runs.
-- ---------------------------------------------------------------------------
alter table public.webhook_events
  add column attempts        integer not null default 0 check (attempts >= 0),
  add column next_attempt_at timestamptz;

-- ---------------------------------------------------------------------------
-- ensure_conversation: atomic insert-or-get.
-- Finds the conversation by the platform's thread id, then by the person. A row
-- first seen through a webhook (synthetic thread id 'participant:<id>') takes
-- the real thread id when it becomes known. Returns the id and whether the row
-- was created by this call.
-- ---------------------------------------------------------------------------
create or replace function private.ensure_conversation(
  p_workspace_id             uuid,
  p_social_account_id        uuid,
  p_external_conversation_id text default null,
  p_participant_external_id  text default null,
  p_participant_name         text default null,
  p_participant_avatar_url   text default null
)
returns table (conversation_id uuid, created boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_platform    text;
  v_real        text := nullif(btrim(coalesce(p_external_conversation_id, '')), '');
  v_participant text := nullif(btrim(coalesce(p_participant_external_id, '')), '');
  v_name        text := nullif(btrim(coalesce(p_participant_name, '')), '');
  v_avatar      text := nullif(btrim(coalesce(p_participant_avatar_url, '')), '');
  v_row         public.conversations;
  v_id          uuid;
  v_attempt     integer;
begin
  if p_workspace_id is null or p_social_account_id is null
     or (v_real is null and v_participant is null) then
    raise exception 'VALIDATION' using errcode = '22023', detail = 'conversation_key_missing';
  end if;

  select sa.platform into v_platform
  from public.social_accounts sa
  where sa.id = p_social_account_id
    and sa.workspace_id = p_workspace_id;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0002', detail = 'social_account_not_found';
  end if;

  -- A concurrent call can insert between the lookup and the insert; the insert
  -- then does nothing and the next round finds that row.
  for v_attempt in 1..3 loop
    v_row := null;
    if v_real is not null then
      select c.* into v_row
      from public.conversations c
      where c.social_account_id = p_social_account_id
        and c.external_conversation_id = v_real
      for update;
    end if;
    if v_row.id is null and v_participant is not null then
      select c.* into v_row
      from public.conversations c
      where c.social_account_id = p_social_account_id
        and c.participant_external_id = v_participant
      for update;
    end if;

    if v_row.id is not null then
      if (v_name is not null and v_name is distinct from v_row.participant_name)
         or (v_avatar is not null and v_avatar is distinct from v_row.participant_avatar_url) then
        update public.conversations c
        set participant_name       = coalesce(v_name, c.participant_name),
            participant_avatar_url = coalesce(v_avatar, c.participant_avatar_url)
        where c.id = v_row.id;
      end if;

      -- Upgrade the synthetic thread id. Another row may already hold the real
      -- id (history from before the unique index): then this row stays as it is.
      if v_real is not null
         and v_row.external_conversation_id <> v_real
         and v_row.external_conversation_id like 'participant:%' then
        begin
          update public.conversations c set external_conversation_id = v_real where c.id = v_row.id;
        exception when unique_violation then
          null;
        end;
      end if;

      if v_participant is not null and v_row.participant_external_id is null then
        begin
          update public.conversations c set participant_external_id = v_participant where c.id = v_row.id;
        exception when unique_violation then
          null;
        end;
      end if;

      conversation_id := v_row.id;
      created := false;
      return next;
      return;
    end if;

    insert into public.conversations as c
      (workspace_id, social_account_id, platform, external_conversation_id, participant_external_id,
       participant_name, participant_avatar_url)
    values
      (p_workspace_id, p_social_account_id, v_platform, coalesce(v_real, 'participant:' || v_participant),
       v_participant, v_name, v_avatar)
    on conflict do nothing
    returning c.id into v_id;

    if v_id is not null then
      conversation_id := v_id;
      created := true;
      return next;
      return;
    end if;
  end loop;

  raise exception 'CONFLICT' using errcode = 'SF409', detail = 'conversation_busy';
end;
$$;

-- ---------------------------------------------------------------------------
-- ingest_message: stores one platform message exactly once and moves the
-- conversation summary in the same transaction.
--   * The conversation row is locked first, so deliveries for one conversation
--     run one after another.
--   * A message that is already stored changes nothing (only the sender of an
--     echoed outbound message is filled in).
--   * The summary moves in one UPDATE that reads the current row: an unread
--     increment cannot be lost, and the preview only advances when this message
--     is at least as new as the newest one stored. An older message that
--     arrives late (first sync, retries) is history, not unread mail.
-- p_preview and p_reply_window_expires_at are computed by the application (the
-- reply window depends on the platform's messaging policy).
-- ---------------------------------------------------------------------------
create or replace function private.ingest_message(
  p_workspace_id            uuid,
  p_conversation_id         uuid,
  p_external_message_id     text,
  p_direction               text,
  p_message_type            text,
  p_platform_created_at     timestamptz,
  p_preview                 text,
  p_body                    text default null,
  p_attachments             jsonb default '[]'::jsonb,
  p_reply_window_expires_at timestamptz default null,
  p_sender_type             text default null,
  p_sent_by                 uuid default null
)
returns table (message_id uuid, inserted boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_inbound     boolean;
  v_sender_type text;
  v_id          uuid;
begin
  if p_workspace_id is null or p_conversation_id is null
     or coalesce(btrim(p_external_message_id), '') = ''
     or p_platform_created_at is null then
    raise exception 'VALIDATION' using errcode = '22023', detail = 'message_arguments';
  end if;
  if p_direction is null or p_direction not in ('inbound', 'outbound') then
    raise exception 'VALIDATION' using errcode = '22023', detail = 'message_direction_unknown';
  end if;
  if p_message_type is null
     or p_message_type not in ('text', 'image', 'video', 'audio', 'file', 'template', 'system') then
    raise exception 'VALIDATION' using errcode = '22023', detail = 'message_type_unknown';
  end if;
  if p_attachments is not null and jsonb_typeof(p_attachments) <> 'array' then
    raise exception 'VALIDATION' using errcode = '22023', detail = 'attachments_not_array';
  end if;

  v_inbound := p_direction = 'inbound';
  v_sender_type := case when v_inbound then 'contact' else coalesce(p_sender_type, 'member') end;
  if v_sender_type not in ('contact', 'member', 'automation') then
    raise exception 'VALIDATION' using errcode = '22023', detail = 'sender_type_unknown';
  end if;

  perform 1
  from public.conversations c
  where c.id = p_conversation_id
    and c.workspace_id = p_workspace_id
  for update;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0002', detail = 'conversation_not_found';
  end if;

  insert into public.messages as m
    (workspace_id, conversation_id, external_message_id, direction, sender_type, sent_by, message_type,
     body, attachments, status, platform_created_at)
  values
    (p_workspace_id, p_conversation_id, btrim(p_external_message_id), p_direction, v_sender_type,
     case when v_inbound then null else p_sent_by end,
     p_message_type, p_body, coalesce(p_attachments, '[]'::jsonb),
     case when v_inbound then 'received' else 'sent' end,
     p_platform_created_at)
  on conflict on constraint messages_conversation_external_key do nothing
  returning m.id into v_id;

  if v_id is null then
    -- Already stored: a repeated delivery, or the platform's echo of a message
    -- sent from this app (which then learns who sent it).
    if not v_inbound and p_sent_by is not null then
      update public.messages m
      set sent_by = p_sent_by, sender_type = v_sender_type
      where m.conversation_id = p_conversation_id
        and m.external_message_id = btrim(p_external_message_id)
        and m.sent_by is null;
    end if;

    select m.id into v_id
    from public.messages m
    where m.conversation_id = p_conversation_id
      and m.external_message_id = btrim(p_external_message_id);

    message_id := v_id;
    inserted := false;
    return next;
    return;
  end if;

  update public.conversations c
  set last_message_at = case
        when c.last_message_at is null or p_platform_created_at >= c.last_message_at then p_platform_created_at
        else c.last_message_at end,
      last_message_preview = case
        when c.last_message_at is null or p_platform_created_at >= c.last_message_at then left(p_preview, 140)
        else c.last_message_preview end,
      last_inbound_at = case
        when v_inbound and (c.last_inbound_at is null or p_platform_created_at > c.last_inbound_at)
          then p_platform_created_at
        else c.last_inbound_at end,
      reply_window_expires_at = case
        when v_inbound and (c.last_inbound_at is null or p_platform_created_at > c.last_inbound_at)
          then p_reply_window_expires_at
        else c.reply_window_expires_at end,
      unread_count = case
        when c.last_message_at is not null and p_platform_created_at < c.last_message_at then c.unread_count
        when v_inbound then c.unread_count + 1
        -- The account answered after the last inbound message: nothing is waiting.
        else 0 end,
      status = case
        when v_inbound and c.status = 'closed'
             and (c.last_message_at is null or p_platform_created_at >= c.last_message_at) then 'open'
        else c.status end
  where c.id = p_conversation_id
    and c.workspace_id = p_workspace_id
    and (
      c.last_message_at is null
      or p_platform_created_at >= c.last_message_at
      or (v_inbound and (c.last_inbound_at is null or p_platform_created_at > c.last_inbound_at))
    );

  message_id := v_id;
  inserted := true;
  return next;
end;
$$;

revoke execute on function private.ensure_conversation(uuid, uuid, text, text, text, text) from public, anon, authenticated;
revoke execute on function private.ingest_message(uuid, uuid, text, text, text, timestamptz, text, text, jsonb, timestamptz, text, uuid)
  from public, anon, authenticated;

-- Public wrappers: executable only with the secret key (service_role).
create or replace function public.ensure_conversation(
  p_workspace_id             uuid,
  p_social_account_id        uuid,
  p_external_conversation_id text default null,
  p_participant_external_id  text default null,
  p_participant_name         text default null,
  p_participant_avatar_url   text default null
)
returns table (conversation_id uuid, created boolean)
language sql
security definer
set search_path = ''
as $$
  select * from private.ensure_conversation(
    p_workspace_id, p_social_account_id, p_external_conversation_id, p_participant_external_id,
    p_participant_name, p_participant_avatar_url);
$$;

create or replace function public.ingest_message(
  p_workspace_id            uuid,
  p_conversation_id         uuid,
  p_external_message_id     text,
  p_direction               text,
  p_message_type            text,
  p_platform_created_at     timestamptz,
  p_preview                 text,
  p_body                    text default null,
  p_attachments             jsonb default '[]'::jsonb,
  p_reply_window_expires_at timestamptz default null,
  p_sender_type             text default null,
  p_sent_by                 uuid default null
)
returns table (message_id uuid, inserted boolean)
language sql
security definer
set search_path = ''
as $$
  select * from private.ingest_message(
    p_workspace_id, p_conversation_id, p_external_message_id, p_direction, p_message_type,
    p_platform_created_at, p_preview, p_body, p_attachments, p_reply_window_expires_at, p_sender_type, p_sent_by);
$$;

revoke execute on function public.ensure_conversation(uuid, uuid, text, text, text, text) from public, anon, authenticated;
revoke execute on function public.ingest_message(uuid, uuid, text, text, text, timestamptz, text, text, jsonb, timestamptz, text, uuid)
  from public, anon, authenticated;
grant execute on function public.ensure_conversation(uuid, uuid, text, text, text, text) to service_role;
grant execute on function public.ingest_message(uuid, uuid, text, text, text, timestamptz, text, text, jsonb, timestamptz, text, uuid)
  to service_role;

-- ---------------------------------------------------------------------------
-- Guard for updates of comments and conversations made with a user session.
-- The column grants already limit a user to status / assigned_to (and
-- unread_count on conversations); this limits the values:
--   * comments.status: 'replied' and 'deleted' are results of a platform call
--     and are written by the server only
--   * assigned_to: an active member of the same workspace, or nobody
--   * conversations.unread_count: a user can only mark as read (0)
-- The server (secret key) and the database functions are not restricted.
-- Security invoker: members can read the memberships of their own workspace.
-- ---------------------------------------------------------------------------
create or replace function private.engagement_guard_user_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;

  if tg_table_name = 'comments' then
    if new.status is distinct from old.status and new.status in ('replied', 'deleted') then
      raise exception 'FORBIDDEN' using errcode = '42501', detail = 'comment_status_server_only';
    end if;
  else
    if new.unread_count is distinct from old.unread_count and new.unread_count <> 0 then
      raise exception 'FORBIDDEN' using errcode = '42501', detail = 'unread_count_reset_only';
    end if;
  end if;

  if new.assigned_to is distinct from old.assigned_to
     and new.assigned_to is not null
     and not exists (
       select 1
       from public.workspace_members wm
       where wm.workspace_id = new.workspace_id
         and wm.user_id = new.assigned_to
         and wm.status = 'active'
     ) then
    raise exception 'VALIDATION' using errcode = '22023', detail = 'assignee_not_member';
  end if;

  return new;
end;
$$;

revoke execute on function private.engagement_guard_user_update() from public, anon, authenticated;

create trigger comments_guard_user_update
before update on public.comments
for each row execute function private.engagement_guard_user_update();

create trigger conversations_guard_user_update
before update on public.conversations
for each row execute function private.engagement_guard_user_update();

-- ===========================================================================
-- 2. Predictions
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- promote_prediction_model: retires the active model of the same account and
-- model type and activates the given one, in one transaction. The rows of that
-- account are locked first, so two promotions cannot interleave and there is
-- never a moment without, or with two, active models.
-- ---------------------------------------------------------------------------
create or replace function private.promote_prediction_model(p_model_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_model public.prediction_models;
begin
  if p_model_id is null then
    raise exception 'VALIDATION' using errcode = '22023', detail = 'model_id_missing';
  end if;

  select pm.* into v_model
  from public.prediction_models pm
  where pm.id = p_model_id;
  if v_model.id is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002', detail = 'model_not_found';
  end if;

  perform 1
  from public.prediction_models pm
  where pm.social_account_id = v_model.social_account_id
    and pm.model_type = v_model.model_type
  order by pm.id
  for update;

  -- Read again: the status may have changed while waiting for the lock.
  select pm.* into v_model
  from public.prediction_models pm
  where pm.id = p_model_id;
  if v_model.id is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002', detail = 'model_not_found';
  end if;
  if v_model.status = 'insufficient_data' then
    raise exception 'CONFLICT' using errcode = 'SF409', detail = 'model_not_promotable';
  end if;
  if v_model.status = 'active' then
    return;
  end if;

  update public.prediction_models pm
  set status = 'retired'
  where pm.social_account_id = v_model.social_account_id
    and pm.model_type = v_model.model_type
    and pm.status = 'active'
    and pm.id <> v_model.id;

  update public.prediction_models pm
  set status = 'active'
  where pm.id = v_model.id;
end;
$$;

revoke execute on function private.promote_prediction_model(uuid) from public, anon, authenticated;

create or replace function public.promote_prediction_model(p_model_id uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  select private.promote_prediction_model(p_model_id);
$$;

revoke execute on function public.promote_prediction_model(uuid) from public, anon, authenticated;
grant execute on function public.promote_prediction_model(uuid) to service_role;

-- ===========================================================================
-- 3. AI
-- ===========================================================================

-- What the provider reported for a call. Null = not reported.
alter table public.ai_generations
  add column latency_ms          integer check (latency_ms >= 0),
  add column finish_reason       text check (finish_reason in ('stop', 'length', 'other')),
  add column provider_request_id text,
  add column repaired            boolean not null default false;

-- ---------------------------------------------------------------------------
-- consume_ai_credits: check and consume in one step.
-- The counter row of the current month is locked, so parallel requests cannot
-- spend past the limit together. p_limit null = unlimited plan.
-- Returns { allowed, used, limit, remaining }. When allowed is false nothing
-- was consumed and "used" is the unchanged total.
-- ---------------------------------------------------------------------------
create or replace function private.consume_ai_credits(p_workspace_id uuid, p_amount integer, p_limit integer default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_period date := private.usage_period_start('ai_credits');
  v_used   bigint;
begin
  if p_workspace_id is null or p_amount is null or p_amount < 0 or (p_limit is not null and p_limit < 0) then
    raise exception 'VALIDATION' using errcode = '22023', detail = 'credit_arguments';
  end if;

  begin
    insert into public.usage_counters (workspace_id, period_start, metric, value)
    values (p_workspace_id, v_period, 'ai_credits', 0)
    on conflict (workspace_id, period_start, metric) do nothing;
  exception when foreign_key_violation then
    raise exception 'NOT_FOUND' using errcode = 'P0002', detail = 'workspace_not_found';
  end;

  select uc.value into v_used
  from public.usage_counters uc
  where uc.workspace_id = p_workspace_id
    and uc.period_start = v_period
    and uc.metric = 'ai_credits'
  for update;

  if p_limit is not null and v_used + p_amount > p_limit then
    return jsonb_build_object(
      'allowed', false,
      'used', v_used,
      'limit', p_limit,
      'remaining', greatest(p_limit - v_used, 0)
    );
  end if;

  update public.usage_counters uc
  set value = uc.value + p_amount
  where uc.workspace_id = p_workspace_id
    and uc.period_start = v_period
    and uc.metric = 'ai_credits'
  returning uc.value into v_used;

  return jsonb_build_object(
    'allowed', true,
    'used', v_used,
    'limit', p_limit,
    'remaining', case when p_limit is null then null else greatest(p_limit - v_used, 0) end
  );
end;
$$;

revoke execute on function private.consume_ai_credits(uuid, integer, integer) from public, anon, authenticated;

create or replace function public.consume_ai_credits(p_workspace_id uuid, p_amount integer, p_limit integer default null)
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select private.consume_ai_credits(p_workspace_id, p_amount, p_limit);
$$;

revoke execute on function public.consume_ai_credits(uuid, integer, integer) from public, anon, authenticated;
grant execute on function public.consume_ai_credits(uuid, integer, integer) to service_role;

-- ===========================================================================
-- 4. Posts
-- ===========================================================================

-- Why a post was sent back by an approver. Written only by reject_post() (the
-- columns are not in the update grant) and cleared when the post leaves draft.
alter table public.posts
  add column rejection_reason text check (char_length(rejection_reason) <= 500),
  add column rejected_by      uuid references public.profiles (id) on delete set null,
  add column rejected_at      timestamptz;

create index posts_rejected_by_idx on public.posts (rejected_by);

-- The status guard of 09, plus: leaving draft (submitted again, approved,
-- scheduled) clears the rejection, for every caller.
create or replace function private.posts_guard_status()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_is_publisher boolean;
begin
  if new.status is not distinct from old.status then
    return new;
  end if;

  if old.status = 'draft' then
    new.rejection_reason := null;
    new.rejected_by := null;
    new.rejected_at := null;
  end if;

  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;

  v_is_publisher := private.has_workspace_role(new.workspace_id, array['owner', 'admin', 'editor']);

  if old.status = 'draft' and new.status = 'pending_approval' then
    return new;
  elsif old.status = 'pending_approval' and new.status = 'draft' then
    return new;
  elsif old.status in ('draft', 'pending_approval') and new.status = 'approved' and v_is_publisher then
    new.approved_by := (select auth.uid());
    new.approved_at := now();
    return new;
  elsif old.status = 'approved' and new.status = 'draft' and v_is_publisher then
    new.approved_by := null;
    new.approved_at := null;
    return new;
  end if;

  raise exception 'FORBIDDEN' using errcode = '42501', detail = 'post_status_transition';
end;
$$;

-- ---------------------------------------------------------------------------
-- update_post_with_variants
-- Saves the editor's state over an existing post in one transaction: the post
-- row, its variants (matched by account) and its media.
-- p_payload has the shape of create_post_with_variants ("source" and
-- "ai_generation_id" are ignored: they do not change after creation). A missing
-- "variants" or "media" key means an empty list.
-- Rules, the same as the table policies and private.user_can_edit_post:
--   * publishers edit any post; contributors their own, while draft or pending
--   * the post must be draft, pending_approval, approved or scheduled
--   * the accounts of a scheduled post cannot change (their jobs exist)
--   * p_expected_updated_at (when given) must equal posts.updated_at, else
--     CONFLICT / stale_version
-- Returns the new posts.updated_at, the next version token.
-- ---------------------------------------------------------------------------
create or replace function public.update_post_with_variants(
  p_post_id             uuid,
  p_payload             jsonb,
  p_expected_updated_at timestamptz default null
)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid         uuid := (select auth.uid());
  v_post        public.posts;
  v_updated_at  timestamptz;
  v_item        jsonb;
  v_index       bigint;
  v_account_id  uuid;
  v_asset_id    uuid;
  v_variant_id  uuid;
  v_account_ids uuid[] := '{}'::uuid[];
  v_media       jsonb := '[]'::jsonb;
  v_same        boolean;
begin
  if v_uid is null then
    raise exception 'UNAUTHENTICATED' using errcode = '28000';
  end if;

  select p.* into v_post
  from public.posts p
  where p.id = p_post_id and p.deleted_at is null
  for update;

  if v_post.id is null
     or not private.has_workspace_role(v_post.workspace_id, array['owner', 'admin', 'editor', 'contributor', 'viewer']) then
    raise exception 'NOT_FOUND' using errcode = 'P0002', detail = 'post_not_found';
  end if;
  if not private.has_workspace_role(v_post.workspace_id, array['owner', 'admin', 'editor', 'contributor']) then
    raise exception 'FORBIDDEN' using errcode = '42501', detail = 'role_not_allowed';
  end if;
  if not private.has_workspace_role(v_post.workspace_id, array['owner', 'admin', 'editor']) then
    if v_post.author_id is distinct from v_uid then
      raise exception 'FORBIDDEN' using errcode = '42501', detail = 'not_post_author';
    end if;
    if v_post.status not in ('draft', 'pending_approval') then
      raise exception 'FORBIDDEN' using errcode = '42501', detail = 'post_locked_for_role';
    end if;
  end if;
  if v_post.status not in ('draft', 'pending_approval', 'approved', 'scheduled') then
    raise exception 'CONFLICT' using errcode = 'SF409', detail = 'post_not_editable';
  end if;
  if p_expected_updated_at is not null and v_post.updated_at is distinct from p_expected_updated_at then
    raise exception 'CONFLICT' using errcode = 'SF409', detail = 'stale_version';
  end if;

  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'VALIDATION' using errcode = '22023', detail = 'payload_not_object';
  end if;
  if p_payload ? 'variants' and jsonb_typeof(p_payload -> 'variants') <> 'array' then
    raise exception 'VALIDATION' using errcode = '22023', detail = 'variants_not_array';
  end if;
  if p_payload ? 'media' and jsonb_typeof(p_payload -> 'media') <> 'array' then
    raise exception 'VALIDATION' using errcode = '22023', detail = 'media_not_array';
  end if;

  update public.posts p
  set title          = nullif(p_payload ->> 'title', ''),
      content        = coalesce(p_payload ->> 'content', ''),
      link_url       = nullif(p_payload ->> 'link_url', ''),
      campaign_label = nullif(p_payload ->> 'campaign_label', '')
  where p.id = v_post.id
  returning p.updated_at into v_updated_at;

  -- Variants -----------------------------------------------------------------
  for v_item in
    select value from jsonb_array_elements(coalesce(p_payload -> 'variants', '[]'::jsonb))
  loop
    v_account_id := private.try_uuid(v_item ->> 'social_account_id');
    if v_account_id is null then
      raise exception 'VALIDATION' using errcode = '22023', detail = 'variant_account_unknown';
    end if;
    if v_account_id = any (v_account_ids) then
      raise exception 'VALIDATION' using errcode = '22023', detail = 'variant_account_duplicate';
    end if;
    if v_item ? 'platform_options' and jsonb_typeof(v_item -> 'platform_options') <> 'object' then
      raise exception 'VALIDATION' using errcode = '22023', detail = 'platform_options_not_object';
    end if;
    v_account_ids := v_account_ids || v_account_id;

    select pv.id into v_variant_id
    from public.post_variants pv
    where pv.post_id = v_post.id and pv.social_account_id = v_account_id;

    if v_variant_id is not null then
      update public.post_variants pv
      set content = v_item ->> 'content',
          platform_options = coalesce(v_item -> 'platform_options', '{}'::jsonb)
      where pv.id = v_variant_id
        and (pv.content is distinct from (v_item ->> 'content')
             or pv.platform_options is distinct from coalesce(v_item -> 'platform_options', '{}'::jsonb));
    else
      if v_post.status = 'scheduled' then
        raise exception 'CONFLICT' using errcode = 'SF409', detail = 'scheduled_accounts_locked';
      end if;
      -- A new variant needs an account that can still be used, as on creation.
      if not exists (
        select 1 from public.social_accounts sa
        where sa.id = v_account_id
          and sa.workspace_id = v_post.workspace_id
          and sa.status <> 'disconnected'
      ) then
        raise exception 'VALIDATION' using errcode = '22023', detail = 'variant_account_unknown';
      end if;

      insert into public.post_variants (workspace_id, post_id, social_account_id, platform, content, platform_options)
      values (
        v_post.workspace_id, v_post.id, v_account_id, '',
        v_item ->> 'content',
        coalesce(v_item -> 'platform_options', '{}'::jsonb)
      );
    end if;
  end loop;

  if exists (
    select 1 from public.post_variants pv
    where pv.post_id = v_post.id and pv.social_account_id <> all (v_account_ids)
  ) then
    if v_post.status = 'scheduled' then
      raise exception 'CONFLICT' using errcode = 'SF409', detail = 'scheduled_accounts_locked';
    end if;
    -- Media attached to a removed variant goes with it (foreign key cascade).
    delete from public.post_variants pv
    where pv.post_id = v_post.id and pv.social_account_id <> all (v_account_ids);
  end if;

  -- Media --------------------------------------------------------------------
  for v_item, v_index in
    select value, ordinality
    from jsonb_array_elements(coalesce(p_payload -> 'media', '[]'::jsonb)) with ordinality
  loop
    v_asset_id := private.try_uuid(v_item ->> 'media_asset_id');
    -- A file that is already attached stays valid even after it was removed
    -- from the library; a new attachment needs a live file.
    if v_asset_id is null or not exists (
      select 1 from public.media_assets ma
      where ma.id = v_asset_id
        and ma.workspace_id = v_post.workspace_id
        and (ma.deleted_at is null
             or exists (select 1 from public.post_media pm
                        where pm.post_id = v_post.id and pm.media_asset_id = ma.id))
    ) then
      raise exception 'VALIDATION' using errcode = '22023', detail = 'media_asset_unknown';
    end if;

    v_variant_id := null;
    if nullif(v_item ->> 'variant_social_account_id', '') is not null then
      select pv.id into v_variant_id
      from public.post_variants pv
      where pv.post_id = v_post.id
        and pv.social_account_id = private.try_uuid(v_item ->> 'variant_social_account_id');
      if v_variant_id is null then
        raise exception 'VALIDATION' using errcode = '22023', detail = 'media_variant_unknown';
      end if;
    end if;

    if v_item ? 'position' and coalesce(v_item ->> 'position', '') !~ '^[0-9]{1,4}$' then
      raise exception 'VALIDATION' using errcode = '22023', detail = 'media_position_invalid';
    end if;

    v_media := v_media || jsonb_build_object(
      'post_variant_id', v_variant_id,
      'media_asset_id', v_asset_id,
      'position', coalesce((v_item ->> 'position')::integer, (v_index - 1)::integer),
      'alt_text', nullif(v_item ->> 'alt_text', '')
    );
  end loop;

  -- Rows are rewritten only when something changed, so an autosave of text
  -- leaves them (and their ids) alone.
  select not exists (
    (select w.post_variant_id, w.media_asset_id, w.position, w.alt_text
     from jsonb_to_recordset(v_media)
       as w (post_variant_id uuid, media_asset_id uuid, position integer, alt_text text)
     except
     select pm.post_variant_id, pm.media_asset_id, pm.position, pm.alt_text
     from public.post_media pm where pm.post_id = v_post.id)
    union all
    (select pm.post_variant_id, pm.media_asset_id, pm.position, pm.alt_text
     from public.post_media pm where pm.post_id = v_post.id
     except
     select w.post_variant_id, w.media_asset_id, w.position, w.alt_text
     from jsonb_to_recordset(v_media)
       as w (post_variant_id uuid, media_asset_id uuid, position integer, alt_text text))
  )
  and (select count(*) from public.post_media pm where pm.post_id = v_post.id) = jsonb_array_length(v_media)
  into v_same;

  if not v_same then
    delete from public.post_media pm where pm.post_id = v_post.id;
    begin
      insert into public.post_media (workspace_id, post_id, post_variant_id, media_asset_id, position, alt_text)
      select v_post.workspace_id, v_post.id, w.post_variant_id, w.media_asset_id, w.position, w.alt_text
      from jsonb_to_recordset(v_media)
        as w (post_variant_id uuid, media_asset_id uuid, position integer, alt_text text);
    exception when unique_violation then
      raise exception 'VALIDATION' using errcode = '22023', detail = 'media_position_duplicate';
    end;
  end if;

  return v_updated_at;
end;
$$;

revoke execute on function public.update_post_with_variants(uuid, jsonb, timestamptz) from public, anon;
grant execute on function public.update_post_with_variants(uuid, jsonb, timestamptz) to authenticated;

-- ---------------------------------------------------------------------------
-- reject_post: a publisher sends a post that waits for approval back to its
-- author as a draft, with the reason.
-- ---------------------------------------------------------------------------
create or replace function public.reject_post(p_post_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := (select auth.uid());
  v_post   public.posts;
  v_reason text := btrim(coalesce(p_reason, ''));
begin
  if v_uid is null then
    raise exception 'UNAUTHENTICATED' using errcode = '28000';
  end if;

  select p.* into v_post
  from public.posts p
  where p.id = p_post_id and p.deleted_at is null
  for update;

  if v_post.id is null
     or not private.has_workspace_role(v_post.workspace_id, array['owner', 'admin', 'editor', 'contributor', 'viewer']) then
    raise exception 'NOT_FOUND' using errcode = 'P0002', detail = 'post_not_found';
  end if;
  if not private.has_workspace_role(v_post.workspace_id, array['owner', 'admin', 'editor']) then
    raise exception 'FORBIDDEN' using errcode = '42501', detail = 'role_not_allowed';
  end if;
  if v_post.status <> 'pending_approval' then
    raise exception 'CONFLICT' using errcode = 'SF409', detail = 'post_not_pending_approval';
  end if;
  if v_reason = '' then
    raise exception 'VALIDATION' using errcode = '22023', detail = 'reason_required';
  end if;
  if char_length(v_reason) > 500 then
    raise exception 'VALIDATION' using errcode = '22023', detail = 'reason_too_long';
  end if;

  update public.posts p
  set status           = 'draft',
      rejection_reason = v_reason,
      rejected_by      = v_uid,
      rejected_at      = now()
  where p.id = v_post.id;
end;
$$;

revoke execute on function public.reject_post(uuid, text) from public, anon;
grant execute on function public.reject_post(uuid, text) to authenticated;

-- ===========================================================================
-- 5. Analytics
-- ===========================================================================

-- Published posts of a workspace by publishing time (top posts, training data).
create index post_variants_workspace_published_idx
  on public.post_variants (workspace_id, published_at desc)
  where status = 'published';

-- ---------------------------------------------------------------------------
-- analytics_top_posts: every post published in the range (UTC days, inclusive)
-- is ranked in SQL by the interactions of its newest snapshot
-- (likes + comments + shares + saves; null when none of the four was reported,
-- ranked last). Security invoker: RLS applies. Returns null when the caller is
-- not a member of the workspace.
--   {
--     "published_count":  posts published in the range,
--     "unmeasured_count": of those, the ones without a snapshot yet (not listed),
--     "posts": [ { variant_id, post_id, social_account_id, platform, account_name,
--                  title, text, published_at, external_post_url, snapshot_date,
--                  impressions, views, reach, likes, comments_count, shares, saves,
--                  clicks, followers, engagement_rate, interactions } ]
--   }
-- p_account_ids null or empty = every account. p_limit is kept within 1..100.
-- ---------------------------------------------------------------------------
create or replace function public.analytics_top_posts(
  p_workspace_id uuid,
  p_from         date,
  p_to           date,
  p_account_ids  uuid[] default null,
  p_limit        integer default 10
)
returns jsonb
language sql
stable
set search_path = ''
as $$
  with published as (
    select pv.id, pv.post_id, pv.social_account_id, pv.platform, pv.published_at,
           pv.external_post_url, pv.content
    from public.post_variants pv
    where pv.workspace_id = p_workspace_id
      and pv.status = 'published'
      and pv.published_at >= (p_from::timestamp at time zone 'UTC')
      and pv.published_at < ((p_to + 1)::timestamp at time zone 'UTC')
      and p_to - p_from between 0 and 731
      and (
        p_account_ids is null
        or cardinality(p_account_ids) = 0
        or pv.social_account_id = any (p_account_ids)
      )
  ),
  measured as (
    select pub.*,
           s.snapshot_date, s.impressions, s.views, s.reach, s.likes, s.comments_count, s.shares,
           s.saves, s.clicks, s.followers, s.engagement_rate,
           case
             when coalesce(s.likes, s.comments_count, s.shares, s.saves) is null then null
             else coalesce(s.likes, 0) + coalesce(s.comments_count, 0) + coalesce(s.shares, 0) + coalesce(s.saves, 0)
           end as interactions
    from published pub
    cross join lateral (
      select sn.snapshot_date, sn.impressions, sn.views, sn.reach, sn.likes, sn.comments_count, sn.shares,
             sn.saves, sn.clicks, sn.followers, sn.engagement_rate
      from public.analytics_snapshots sn
      where sn.post_variant_id = pub.id
        and sn.workspace_id = p_workspace_id
        and sn.scope = 'post'
      order by sn.snapshot_date desc
      limit 1
    ) s
  ),
  ranked as (
    select m.*,
           row_number() over (order by m.interactions desc nulls last, m.published_at desc, m.id) as position
    from measured m
  )
  select case
    when p_workspace_id in (select private.user_workspace_ids()) then
      jsonb_build_object(
        'published_count', (select count(*) from published),
        'unmeasured_count', (select count(*) from published) - (select count(*) from measured),
        'posts', coalesce((
          select jsonb_agg(
            jsonb_build_object(
              'variant_id', r.id,
              'post_id', r.post_id,
              'social_account_id', r.social_account_id,
              'platform', r.platform,
              'account_name', sa.display_name,
              'title', p.title,
              'text', left(coalesce(r.content, p.content), 240),
              'published_at', r.published_at,
              'external_post_url', r.external_post_url,
              'snapshot_date', r.snapshot_date,
              'impressions', r.impressions,
              'views', r.views,
              'reach', r.reach,
              'likes', r.likes,
              'comments_count', r.comments_count,
              'shares', r.shares,
              'saves', r.saves,
              'clicks', r.clicks,
              'followers', r.followers,
              'engagement_rate', r.engagement_rate,
              'interactions', r.interactions
            )
            order by r.position
          )
          from ranked r
          left join public.posts p on p.id = r.post_id
          left join public.social_accounts sa on sa.id = r.social_account_id
          where r.position <= least(greatest(coalesce(p_limit, 10), 1), 100)
        ), '[]'::jsonb)
      )
    else null
  end;
$$;

revoke execute on function public.analytics_top_posts(uuid, date, date, uuid[], integer) from public, anon;
grant execute on function public.analytics_top_posts(uuid, date, date, uuid[], integer) to authenticated;
