-- 09 posts
-- posts, post_variants, post_media, their policies, the status guard, the
-- create_post_with_variants RPC and the Realtime triggers for post status.

-- ---------------------------------------------------------------------------
-- posts
-- ---------------------------------------------------------------------------
create table public.posts (
  id               uuid primary key default gen_random_uuid(),
  workspace_id     uuid not null references public.workspaces (id) on delete cascade,
  author_id        uuid references public.profiles (id) on delete set null,
  title            text,
  content          text not null default '',
  link_url         text,
  status           text not null default 'draft' check (status in (
                     'draft', 'pending_approval', 'approved', 'scheduled', 'publishing',
                     'published', 'partially_published', 'failed', 'cancelled')),
  scheduled_at     timestamptz,
  timezone         text,
  source           text not null default 'manual' check (source in ('manual', 'ai', 'automation')),
  -- Foreign key to ai_generations is added in 13 (the table does not exist yet).
  ai_generation_id uuid,
  campaign_label   text,
  approved_by      uuid references public.profiles (id) on delete set null,
  approved_at      timestamptz,
  published_at     timestamptz,
  deleted_at       timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint posts_workspace_id_id_key unique (workspace_id, id)
);

create index posts_workspace_status_scheduled_idx on public.posts (workspace_id, status, scheduled_at);
create index posts_workspace_created_idx on public.posts (workspace_id, created_at desc);
create index posts_author_id_idx on public.posts (author_id);
create index posts_approved_by_idx on public.posts (approved_by);
create index posts_ai_generation_id_idx on public.posts (ai_generation_id);

alter table public.posts enable row level security;

create trigger posts_set_updated_at
before update on public.posts
for each row execute function public.set_updated_at();

-- status is absent from the insert grant: a row created with a user session is
-- always a draft. Result columns (published_at, approved_*) are never writable
-- with a user session.
revoke all on table public.posts from anon, authenticated;
grant select, delete on table public.posts to authenticated;
grant insert (id, workspace_id, author_id, title, content, link_url, campaign_label, source,
              ai_generation_id, scheduled_at, timezone)
  on table public.posts to authenticated;
grant update (title, content, link_url, campaign_label, status, scheduled_at, timezone, deleted_at)
  on table public.posts to authenticated;
grant all on table public.posts to service_role;

create policy "posts_select_members"
on public.posts for select to authenticated
using ( workspace_id in (select private.user_workspace_ids()) );

create policy "posts_insert_writers"
on public.posts for insert to authenticated
with check (
  workspace_id in (select private.user_workspace_ids_with_role(array['owner', 'admin', 'editor', 'contributor']))
  and author_id = (select auth.uid())
);

-- Publishers: any post. Contributors: their own, while draft or pending approval.
create policy "posts_update_writers"
on public.posts for update to authenticated
using (
  workspace_id in (select private.user_workspace_ids_with_role(array['owner', 'admin', 'editor']))
  or (
    author_id = (select auth.uid())
    and status in ('draft', 'pending_approval')
    and workspace_id in (select private.user_workspace_ids_with_role(array['contributor']))
  )
)
with check (
  workspace_id in (select private.user_workspace_ids_with_role(array['owner', 'admin', 'editor']))
  or (
    author_id = (select auth.uid())
    and status in ('draft', 'pending_approval')
    and workspace_id in (select private.user_workspace_ids_with_role(array['contributor']))
  )
);

-- Publishers: any post. Contributors: their own drafts.
create policy "posts_delete_writers"
on public.posts for delete to authenticated
using (
  workspace_id in (select private.user_workspace_ids_with_role(array['owner', 'admin', 'editor']))
  or (
    author_id = (select auth.uid())
    and status = 'draft'
    and workspace_id in (select private.user_workspace_ids_with_role(array['contributor']))
  )
);

-- Status guard for writes made with a user session. Every other status
-- (scheduled, publishing, published, ...) is set only by the scheduling RPCs
-- and the worker functions, which run as the function owner.
create or replace function private.posts_guard_status()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_is_publisher boolean;
begin
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;
  if new.status is not distinct from old.status then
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

revoke execute on function private.posts_guard_status() from public, anon;
grant execute on function private.posts_guard_status() to authenticated;

create trigger posts_guard_status
before update of status on public.posts
for each row execute function private.posts_guard_status();

-- May the current user change this post (and so its variants and media)?
create or replace function private.user_can_edit_post(p_post_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.posts p
    where p.id = p_post_id
      and (
        p.workspace_id in (select private.user_workspace_ids_with_role(array['owner', 'admin', 'editor']))
        or (
          p.author_id = (select auth.uid())
          and p.status in ('draft', 'pending_approval')
          and p.workspace_id in (select private.user_workspace_ids_with_role(array['contributor']))
        )
      )
  );
$$;

revoke execute on function private.user_can_edit_post(uuid) from public, anon;
grant execute on function private.user_can_edit_post(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- post_variants: the post as it goes to one social account.
-- ---------------------------------------------------------------------------
create table public.post_variants (
  id                uuid primary key default gen_random_uuid(),
  workspace_id      uuid not null references public.workspaces (id) on delete cascade,
  post_id           uuid not null,
  social_account_id uuid not null,
  -- Copied from the account by trigger.
  platform          text not null,
  content           text,
  platform_options  jsonb not null default '{}'::jsonb,
  status            text not null default 'pending' check (status in (
                      'pending', 'scheduled', 'publishing', 'published', 'failed', 'cancelled',
                      'needs_verification')),
  external_post_id  text,
  external_post_url text,
  published_at      timestamptz,
  error_code        text,
  error_message     text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  constraint post_variants_post_account_key unique (post_id, social_account_id),
  constraint post_variants_workspace_id_id_key unique (workspace_id, id),
  constraint post_variants_post_fkey
    foreign key (workspace_id, post_id) references public.posts (workspace_id, id) on delete cascade,
  -- Disconnecting keeps history: the account row stays with status 'disconnected'
  -- and cannot be deleted while a variant points at it. "no action" (checked at
  -- the end of the statement) rather than "restrict", so that hard-deleting a
  -- whole workspace can still cascade through both tables.
  constraint post_variants_social_account_fkey
    foreign key (workspace_id, social_account_id)
    references public.social_accounts (workspace_id, id) on delete no action
);

create index post_variants_workspace_status_idx on public.post_variants (workspace_id, status);
create index post_variants_post_id_idx on public.post_variants (post_id);
create index post_variants_social_account_id_idx on public.post_variants (social_account_id);
create index post_variants_account_external_idx on public.post_variants (social_account_id, external_post_id);

alter table public.post_variants enable row level security;

create trigger post_variants_set_updated_at
before update on public.post_variants
for each row execute function public.set_updated_at();

create or replace function private.post_variants_set_platform()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  select sa.platform into new.platform
  from public.social_accounts sa
  where sa.id = new.social_account_id
    and sa.workspace_id = new.workspace_id;

  if not found then
    raise exception 'VALIDATION' using errcode = '23503', detail = 'social_account_not_in_workspace';
  end if;
  return new;
end;
$$;

revoke execute on function private.post_variants_set_platform() from public, anon, authenticated;

create trigger post_variants_set_platform
before insert or update of social_account_id, workspace_id on public.post_variants
for each row execute function private.post_variants_set_platform();

-- Result columns (status, external ids, errors) are written by the server only.
revoke all on table public.post_variants from anon, authenticated;
grant select, delete on table public.post_variants to authenticated;
grant insert (id, workspace_id, post_id, social_account_id, content, platform_options)
  on table public.post_variants to authenticated;
grant update (content, platform_options) on table public.post_variants to authenticated;
grant all on table public.post_variants to service_role;

create policy "post_variants_select_members"
on public.post_variants for select to authenticated
using ( workspace_id in (select private.user_workspace_ids()) );

create policy "post_variants_insert_writers"
on public.post_variants for insert to authenticated
with check (
  workspace_id in (select private.user_workspace_ids_with_role(array['owner', 'admin', 'editor', 'contributor']))
  and private.user_can_edit_post(post_id)
);

create policy "post_variants_update_writers"
on public.post_variants for update to authenticated
using (
  workspace_id in (select private.user_workspace_ids_with_role(array['owner', 'admin', 'editor', 'contributor']))
  and private.user_can_edit_post(post_id)
)
with check (
  workspace_id in (select private.user_workspace_ids_with_role(array['owner', 'admin', 'editor', 'contributor']))
  and private.user_can_edit_post(post_id)
);

create policy "post_variants_delete_writers"
on public.post_variants for delete to authenticated
using (
  workspace_id in (select private.user_workspace_ids_with_role(array['owner', 'admin', 'editor', 'contributor']))
  and private.user_can_edit_post(post_id)
);

-- ---------------------------------------------------------------------------
-- post_media: media attached to a post (post_variant_id null) or to one variant.
-- ---------------------------------------------------------------------------
create table public.post_media (
  id              uuid primary key default gen_random_uuid(),
  workspace_id    uuid not null references public.workspaces (id) on delete cascade,
  post_id         uuid not null,
  post_variant_id uuid,
  media_asset_id  uuid not null,
  position        integer not null default 0 check (position >= 0),
  alt_text        text,
  created_at      timestamptz not null default now(),
  constraint post_media_post_fkey
    foreign key (workspace_id, post_id) references public.posts (workspace_id, id) on delete cascade,
  constraint post_media_post_variant_fkey
    foreign key (workspace_id, post_variant_id) references public.post_variants (workspace_id, id) on delete cascade,
  constraint post_media_media_asset_fkey
    -- A used asset cannot be deleted ("no action", see post_variants).
    foreign key (workspace_id, media_asset_id) references public.media_assets (workspace_id, id) on delete no action
);

create unique index post_media_post_variant_position_idx
  on public.post_media (post_id, post_variant_id, position) nulls not distinct;
create index post_media_workspace_id_idx on public.post_media (workspace_id);
create index post_media_post_variant_id_idx on public.post_media (post_variant_id);
create index post_media_media_asset_id_idx on public.post_media (media_asset_id);

alter table public.post_media enable row level security;

revoke all on table public.post_media from anon, authenticated;
grant select, delete on table public.post_media to authenticated;
grant insert (id, workspace_id, post_id, post_variant_id, media_asset_id, position, alt_text)
  on table public.post_media to authenticated;
grant update (position, alt_text) on table public.post_media to authenticated;
grant all on table public.post_media to service_role;

create policy "post_media_select_members"
on public.post_media for select to authenticated
using ( workspace_id in (select private.user_workspace_ids()) );

create policy "post_media_insert_writers"
on public.post_media for insert to authenticated
with check (
  workspace_id in (select private.user_workspace_ids_with_role(array['owner', 'admin', 'editor', 'contributor']))
  and private.user_can_edit_post(post_id)
);

create policy "post_media_update_writers"
on public.post_media for update to authenticated
using (
  workspace_id in (select private.user_workspace_ids_with_role(array['owner', 'admin', 'editor', 'contributor']))
  and private.user_can_edit_post(post_id)
)
with check (
  workspace_id in (select private.user_workspace_ids_with_role(array['owner', 'admin', 'editor', 'contributor']))
  and private.user_can_edit_post(post_id)
);

create policy "post_media_delete_writers"
on public.post_media for delete to authenticated
using (
  workspace_id in (select private.user_workspace_ids_with_role(array['owner', 'admin', 'editor', 'contributor']))
  and private.user_can_edit_post(post_id)
);

-- ---------------------------------------------------------------------------
-- create_post_with_variants
-- p_payload:
--   {
--     "title": text?, "content": text?, "link_url": text?, "campaign_label": text?,
--     "source": "manual" | "ai" | "automation" (default "manual"),
--     "ai_generation_id": uuid?,
--     "variants": [ { "social_account_id": uuid, "content": text?, "platform_options": object? } ],
--     "media":    [ { "media_asset_id": uuid, "position": int?, "alt_text": text?,
--                     "variant_social_account_id": uuid? } ]
--   }
-- Returns the new post id. The post is always a draft.
-- ---------------------------------------------------------------------------
create or replace function public.create_post_with_variants(p_workspace_id uuid, p_payload jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid           uuid := (select auth.uid());
  v_post_id       uuid;
  v_source        text;
  v_generation_id uuid;
  v_item          jsonb;
  v_index         bigint;
  v_account_id    uuid;
  v_asset_id      uuid;
  v_variant_id    uuid;
begin
  if v_uid is null then
    raise exception 'UNAUTHENTICATED' using errcode = '28000';
  end if;
  if not private.has_workspace_role(p_workspace_id, array['owner', 'admin', 'editor', 'contributor', 'viewer']) then
    raise exception 'NOT_FOUND' using errcode = 'P0002', detail = 'workspace_not_found';
  end if;
  if not private.has_workspace_role(p_workspace_id, array['owner', 'admin', 'editor', 'contributor']) then
    raise exception 'FORBIDDEN' using errcode = '42501', detail = 'role_not_allowed';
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

  v_source := coalesce(p_payload ->> 'source', 'manual');
  if v_source not in ('manual', 'ai', 'automation') then
    raise exception 'VALIDATION' using errcode = '22023', detail = 'source_unknown';
  end if;

  if nullif(p_payload ->> 'ai_generation_id', '') is not null then
    v_generation_id := private.try_uuid(p_payload ->> 'ai_generation_id');
    if v_generation_id is null or not exists (
      select 1 from public.ai_generations g
      where g.id = v_generation_id and g.workspace_id = p_workspace_id
    ) then
      raise exception 'VALIDATION' using errcode = '22023', detail = 'ai_generation_unknown';
    end if;
  end if;

  insert into public.posts (workspace_id, author_id, title, content, link_url, campaign_label, source, ai_generation_id)
  values (
    p_workspace_id,
    v_uid,
    nullif(p_payload ->> 'title', ''),
    coalesce(p_payload ->> 'content', ''),
    nullif(p_payload ->> 'link_url', ''),
    nullif(p_payload ->> 'campaign_label', ''),
    v_source,
    v_generation_id
  )
  returning id into v_post_id;

  for v_item in
    select value from jsonb_array_elements(coalesce(p_payload -> 'variants', '[]'::jsonb))
  loop
    v_account_id := private.try_uuid(v_item ->> 'social_account_id');
    if v_account_id is null or not exists (
      select 1 from public.social_accounts sa
      where sa.id = v_account_id
        and sa.workspace_id = p_workspace_id
        and sa.status <> 'disconnected'
    ) then
      raise exception 'VALIDATION' using errcode = '22023', detail = 'variant_account_unknown';
    end if;
    if v_item ? 'platform_options' and jsonb_typeof(v_item -> 'platform_options') <> 'object' then
      raise exception 'VALIDATION' using errcode = '22023', detail = 'platform_options_not_object';
    end if;

    begin
      insert into public.post_variants (workspace_id, post_id, social_account_id, platform, content, platform_options)
      values (
        p_workspace_id, v_post_id, v_account_id, '',
        v_item ->> 'content',
        coalesce(v_item -> 'platform_options', '{}'::jsonb)
      );
    exception when unique_violation then
      raise exception 'VALIDATION' using errcode = '22023', detail = 'variant_account_duplicate';
    end;
  end loop;

  for v_item, v_index in
    select value, ordinality
    from jsonb_array_elements(coalesce(p_payload -> 'media', '[]'::jsonb)) with ordinality
  loop
    v_asset_id := private.try_uuid(v_item ->> 'media_asset_id');
    if v_asset_id is null or not exists (
      select 1 from public.media_assets ma
      where ma.id = v_asset_id
        and ma.workspace_id = p_workspace_id
        and ma.deleted_at is null
    ) then
      raise exception 'VALIDATION' using errcode = '22023', detail = 'media_asset_unknown';
    end if;

    v_variant_id := null;
    if nullif(v_item ->> 'variant_social_account_id', '') is not null then
      select pv.id into v_variant_id
      from public.post_variants pv
      where pv.post_id = v_post_id
        and pv.social_account_id = private.try_uuid(v_item ->> 'variant_social_account_id');
      if v_variant_id is null then
        raise exception 'VALIDATION' using errcode = '22023', detail = 'media_variant_unknown';
      end if;
    end if;

    if v_item ? 'position' and coalesce(v_item ->> 'position', '') !~ '^[0-9]{1,4}$' then
      raise exception 'VALIDATION' using errcode = '22023', detail = 'media_position_invalid';
    end if;

    begin
      insert into public.post_media (workspace_id, post_id, post_variant_id, media_asset_id, position, alt_text)
      values (
        p_workspace_id, v_post_id, v_variant_id, v_asset_id,
        coalesce((v_item ->> 'position')::integer, (v_index - 1)::integer),
        nullif(v_item ->> 'alt_text', '')
      );
    exception when unique_violation then
      raise exception 'VALIDATION' using errcode = '22023', detail = 'media_position_duplicate';
    end;
  end loop;

  return v_post_id;
end;
$$;

revoke execute on function public.create_post_with_variants(uuid, jsonb) from public, anon;
grant execute on function public.create_post_with_variants(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- Realtime: workspace:<workspace_id>:posts
-- ---------------------------------------------------------------------------
create or replace function private.posts_broadcast_status()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_table_name = 'posts' then
    perform private.broadcast(
      'workspace:' || new.workspace_id::text || ':posts',
      'post.status_changed',
      jsonb_build_object('id', new.id, 'status', new.status)
    );
  else
    perform private.broadcast(
      'workspace:' || new.workspace_id::text || ':posts',
      'variant.status_changed',
      jsonb_build_object('id', new.id, 'post_id', new.post_id, 'status', new.status)
    );
  end if;
  return null;
end;
$$;

revoke execute on function private.posts_broadcast_status() from public, anon, authenticated;

create trigger posts_broadcast_status
after update of status on public.posts
for each row when (old.status is distinct from new.status)
execute function private.posts_broadcast_status();

create trigger post_variants_broadcast_status
after update of status on public.post_variants
for each row when (old.status is distinct from new.status)
execute function private.posts_broadcast_status();
