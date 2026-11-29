-- 08 media
-- media_assets, the storage buckets and the storage policies.

-- ---------------------------------------------------------------------------
-- media_assets
-- ---------------------------------------------------------------------------
create table public.media_assets (
  id              uuid primary key default gen_random_uuid(),
  workspace_id    uuid not null references public.workspaces (id) on delete cascade,
  uploaded_by     uuid references public.profiles (id) on delete set null,
  bucket          text not null default 'media',
  -- <workspace_id>/<asset_id>/<file_name>
  storage_path    text not null unique,
  file_name       text not null,
  mime_type       text not null,
  kind            text not null check (kind in ('image', 'video', 'gif', 'document')),
  size_bytes      bigint not null check (size_bytes >= 0),
  width           integer,
  height          integer,
  duration_ms     integer,
  alt_text        text,
  folder          text not null default '/',
  tags            text[] not null default '{}'::text[],
  checksum_sha256 text,
  status          text not null default 'uploading' check (status in ('uploading', 'ready', 'failed')),
  deleted_at      timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint media_assets_workspace_id_id_key unique (workspace_id, id),
  -- The file must live in the workspace's own folder.
  constraint media_assets_path_in_workspace check (storage_path like workspace_id::text || '/%')
);

create index media_assets_workspace_created_idx
  on public.media_assets (workspace_id, created_at desc) where deleted_at is null;
create index media_assets_tags_idx on public.media_assets using gin (tags);
create index media_assets_workspace_checksum_idx on public.media_assets (workspace_id, checksum_sha256);
create index media_assets_uploaded_by_idx on public.media_assets (uploaded_by);
create index media_assets_deleted_at_idx on public.media_assets (deleted_at) where deleted_at is not null;

alter table public.media_assets enable row level security;

create trigger media_assets_set_updated_at
before update on public.media_assets
for each row execute function public.set_updated_at();

revoke all on table public.media_assets from anon, authenticated;
grant select, delete on table public.media_assets to authenticated;
grant insert (id, workspace_id, uploaded_by, bucket, storage_path, file_name, mime_type, kind,
              size_bytes, width, height, duration_ms, alt_text, folder, tags, checksum_sha256)
  on table public.media_assets to authenticated;
grant update (file_name, mime_type, kind, size_bytes, width, height, duration_ms, alt_text,
              folder, tags, checksum_sha256, status, deleted_at)
  on table public.media_assets to authenticated;
grant all on table public.media_assets to service_role;

create policy "media_assets_select_members"
on public.media_assets for select to authenticated
using ( workspace_id in (select private.user_workspace_ids()) );

create policy "media_assets_insert_writers"
on public.media_assets for insert to authenticated
with check (
  workspace_id in (select private.user_workspace_ids_with_role(array['owner', 'admin', 'editor', 'contributor']))
  and uploaded_by = (select auth.uid())
);

-- Publishers: every asset. Contributors: their own uploads.
create policy "media_assets_update_writers"
on public.media_assets for update to authenticated
using (
  workspace_id in (select private.user_workspace_ids_with_role(array['owner', 'admin', 'editor']))
  or (
    uploaded_by = (select auth.uid())
    and workspace_id in (select private.user_workspace_ids_with_role(array['contributor']))
  )
)
with check (
  workspace_id in (select private.user_workspace_ids_with_role(array['owner', 'admin', 'editor']))
  or (
    uploaded_by = (select auth.uid())
    and workspace_id in (select private.user_workspace_ids_with_role(array['contributor']))
  )
);

create policy "media_assets_delete_writers"
on public.media_assets for delete to authenticated
using (
  workspace_id in (select private.user_workspace_ids_with_role(array['owner', 'admin', 'editor']))
  or (
    uploaded_by = (select auth.uid())
    and workspace_id in (select private.user_workspace_ids_with_role(array['contributor']))
  )
);

-- ---------------------------------------------------------------------------
-- Storage buckets
--   media:   private. Object path <workspace_id>/<asset_id>/<file_name>.
--   avatars: public read. Object path <user_id>/<file_name>.
-- Size and MIME limits are placeholders until plan limits are final.
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  (
    'media', 'media', false, 524288000,
    array['image/jpeg', 'image/png', 'image/webp', 'image/gif',
          'video/mp4', 'video/quicktime', 'video/webm', 'application/pdf']
  ),
  (
    'avatars', 'avatars', true, 2097152,
    array['image/jpeg', 'image/png', 'image/webp']
  )
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

-- ---------------------------------------------------------------------------
-- Storage policies. The first path segment is the tenant (media) or the user
-- (avatars). private.try_uuid() returns null for a malformed segment, so a bad
-- path is simply denied.
-- ---------------------------------------------------------------------------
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
      (select private.user_workspace_ids_with_role(array['owner', 'admin', 'editor', 'contributor']))
);

create policy "media_delete_publishers"
on storage.objects for delete to authenticated
using (
  bucket_id = 'media'
  and private.try_uuid((storage.foldername(name))[1]) in
      (select private.user_workspace_ids_with_role(array['owner', 'admin', 'editor']))
);

-- avatars: the bucket is public, so files are served by URL without a policy.
-- The select policy lets a user list and overwrite their own folder.
create policy "avatars_select_own"
on storage.objects for select to authenticated
using (
  bucket_id = 'avatars'
  and private.try_uuid((storage.foldername(name))[1]) = (select auth.uid())
);

create policy "avatars_insert_own"
on storage.objects for insert to authenticated
with check (
  bucket_id = 'avatars'
  and private.try_uuid((storage.foldername(name))[1]) = (select auth.uid())
);

create policy "avatars_update_own"
on storage.objects for update to authenticated
using (
  bucket_id = 'avatars'
  and private.try_uuid((storage.foldername(name))[1]) = (select auth.uid())
)
with check (
  bucket_id = 'avatars'
  and private.try_uuid((storage.foldername(name))[1]) = (select auth.uid())
);

create policy "avatars_delete_own"
on storage.objects for delete to authenticated
using (
  bucket_id = 'avatars'
  and private.try_uuid((storage.foldername(name))[1]) = (select auth.uid())
);
