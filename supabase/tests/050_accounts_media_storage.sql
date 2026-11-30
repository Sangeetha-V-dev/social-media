-- social_accounts, credentials, oauth_states, media_assets, storage policies.
begin;
select no_plan();

select tests.create_fixtures();

-- ===========================================================================
-- social_accounts
-- ===========================================================================
select is(tests.run_as(u, $$select 1 from public.social_accounts$$), 'rows:2', format('social_accounts: %s reads the accounts', u))
from unnest(array['a_owner', 'a_admin', 'a_editor', 'a_contributor', 'a_viewer']) u;

select is(tests.run_as(u, $$update public.social_accounts set display_name = 'Renamed' where id = tests.id('a_account')$$),
  expected, format('social_accounts: rename by %s -> %s', u, expected))
from (values ('a_owner', 'rows:1'), ('a_admin', 'rows:1'), ('a_editor', 'rows:0'),
             ('a_contributor', 'rows:0'), ('a_viewer', 'rows:0')) t (u, expected);

select is(tests.run_as('a_owner', format($$update public.social_accounts set %s where id = tests.id('a_account')$$, c)),
  'error:42501', format('social_accounts: only display_name is writable (%s)', c))
from unnest(array[$$status = 'active'$$, $$capabilities = '{"publish": true}'$$, $$granted_scopes = '{all}'$$,
                  $$external_account_id = 'other'$$, $$metadata = '{}'$$, $$token_expires_at = now()$$,
                  $$workspace_id = tests.id('ws_b')$$]) c;

select is(tests.run_as('a_owner', $$insert into public.social_accounts (workspace_id, platform, account_type, external_account_id, display_name)
  values (tests.id('ws_a'), 'x', 'user', 'self-made', 'Self made')$$), 'error:42501',
  'social_accounts: no insert with a user session (OAuth callback only)');

-- Migration 18: no hard delete with a user session (a_account2 has no posts, so
-- only the missing privilege stops it). Disconnecting keeps the row.
select is(tests.run_as(u, $$delete from public.social_accounts where id = tests.id('a_account2')$$),
  expected, format('social_accounts: delete by %s -> %s', u, expected))
from (values ('a_owner', 'error:42501'), ('a_admin', 'error:42501'), ('a_editor', 'error:42501'),
             ('a_contributor', 'error:42501'), ('a_viewer', 'error:42501')) t (u, expected);
select is(tests.run_as('service_role', $$delete from public.social_accounts where id = tests.id('a_account')$$),
  'error:23503', 'social_accounts: an account with post history cannot be deleted, not even by the server');

select throws_ok($$insert into public.social_accounts (workspace_id, platform, account_type, external_account_id, display_name)
  values (tests.id('ws_a'), 'facebook', 'page', 'ext-a', 'Duplicate')$$, '23505', null,
  'social_accounts: the same platform account is connected once per workspace');
select lives_ok($$insert into public.social_accounts (workspace_id, platform, account_type, external_account_id, display_name)
  values (tests.id('ws_b'), 'facebook', 'page', 'ext-a', 'Same page, other workspace')$$,
  'social_accounts: another workspace may connect the same platform account');
select throws_ok($$insert into public.social_accounts (workspace_id, platform, account_type, external_account_id, display_name)
  values (tests.id('ws_a'), 'myspace', 'page', 'm-1', 'Nope')$$, '23514', null, 'social_accounts: unknown platform rejected');

select is(
  (select count(*) from information_schema.columns c
   where c.table_schema = 'public' and c.table_name = 'social_accounts'
     and (c.column_name ilike '%token%' and c.column_name <> 'token_expires_at' or c.column_name ilike '%secret%' or c.column_name ilike '%ciphertext%')),
  0::bigint, 'social_accounts: has no token or secret column');

-- ===========================================================================
-- social_account_credentials / oauth_states (server-only)
-- ===========================================================================
select is(tests.run_as(u, $$select 1 from public.social_account_credentials$$), 'error:42501',
  format('credentials: %s cannot read', u))
from unnest(array['a_owner', 'a_admin', 'a_editor', 'a_contributor', 'a_viewer', 'outsider', 'anon']) u;
select is(tests.run_as('a_owner', $$select access_token_ciphertext from public.social_account_credentials$$), 'error:42501',
  'credentials: the ciphertext column is unreadable for the owner');
select is(tests.run_as('a_owner', $$update public.social_account_credentials set refresh_failure_count = 0$$), 'error:42501',
  'credentials: the owner cannot update');
select is(tests.run_as('a_owner', $$delete from public.social_account_credentials$$), 'error:42501',
  'credentials: the owner cannot delete');
select is(tests.run_as('service_role', $$select 1 from public.social_account_credentials$$), 'rows:2',
  'credentials: the server reads them');

select throws_ok($$insert into public.social_account_credentials (social_account_id, workspace_id, access_token_ciphertext, key_version)
  values (tests.id('a_account2'), tests.id('ws_a'), 'plain-access-token', 1)$$, '23514', null,
  'credentials: a value that is not in the v<n>.<iv>.<tag>.<ciphertext> format is rejected');
select throws_ok($$insert into public.social_account_credentials (social_account_id, workspace_id, access_token_ciphertext, key_version)
  values (tests.id('a_account2'), tests.id('ws_b'), 'v1.aXY.dGFn.Y2lwaGVy', 1)$$, '23503', null,
  'credentials: must belong to the same workspace as the account');
select lives_ok($$insert into public.social_account_credentials (social_account_id, workspace_id, access_token_ciphertext, refresh_token_ciphertext, key_version)
  values (tests.id('a_account2'), tests.id('ws_a'), 'v2.aXY-_.dGFn.Y2lwaGVy', 'v2.aXY.dGFn.cmVm', 2)$$,
  'credentials: a well-formed ciphertext is stored');
delete from public.social_accounts where id = tests.id('a_account2');
select is((select count(*) from public.social_account_credentials where social_account_id = tests.id('a_account2')), 0::bigint,
  'credentials: deleted with the account');

select is(tests.run_as(u, $$select 1 from public.oauth_states$$), 'error:42501', format('oauth_states: %s cannot read', u))
from unnest(array['a_owner', 'a_viewer', 'anon']) u;
select throws_ok($$insert into public.oauth_states (state_hash, workspace_id, user_id, platform)
  values ('state-a', tests.id('ws_a'), tests.id('a_owner'), 'facebook')$$, '23505', null, 'oauth_states: a state value is unique');
select throws_ok($$insert into public.oauth_states (state_hash, workspace_id, user_id, platform, redirect_to)
  values ('state-open-redirect', tests.id('ws_a'), tests.id('a_owner'), 'facebook', 'https://evil.example')$$, '23514', null,
  'oauth_states: redirect_to must be a relative path');
select is(
  (select expires_at between now() + interval '9 minutes' and now() + interval '11 minutes'
   from public.oauth_states where id = tests.id('a_oauth_state')),
  true, 'oauth_states: expires after 10 minutes by default');

-- ===========================================================================
-- media_assets
-- ===========================================================================
select is(tests.run_as(u, $$select 1 from public.media_assets$$), 'rows:2', format('media_assets: %s reads', u))
from unnest(array['a_owner', 'a_admin', 'a_editor', 'a_contributor', 'a_viewer']) u;

select is(tests.run_as(u, format($$insert into public.media_assets (workspace_id, uploaded_by, storage_path, file_name, mime_type, kind, size_bytes)
  values (tests.id('ws_a'), tests.id(%L), tests.id('ws_a')::text || '/new/file.png', 'file.png', 'image/png', 'image', 10)$$, u)),
  expected, format('media_assets: insert by %s -> %s', u, expected))
from (values ('a_owner', 'rows:1'), ('a_admin', 'rows:1'), ('a_editor', 'rows:1'),
             ('a_contributor', 'rows:1'), ('a_viewer', 'error:42501')) t (u, expected);

select is(tests.run_as('a_contributor', $$insert into public.media_assets (workspace_id, uploaded_by, storage_path, file_name, mime_type, kind, size_bytes)
  values (tests.id('ws_a'), tests.id('a_editor'), tests.id('ws_a')::text || '/new/file.png', 'file.png', 'image/png', 'image', 10)$$),
  'error:42501', 'media_assets: uploaded_by must be the caller');
select is(tests.run_as('a_contributor', $$insert into public.media_assets (workspace_id, uploaded_by, storage_path, file_name, mime_type, kind, size_bytes)
  values (tests.id('ws_a'), tests.id('a_contributor'), tests.id('ws_b')::text || '/new/file.png', 'file.png', 'image/png', 'image', 10)$$),
  'error:23514', 'media_assets: the storage path must be inside the own workspace folder');
select is(tests.run_as('a_contributor', $$insert into public.media_assets (workspace_id, uploaded_by, storage_path, file_name, mime_type, kind, size_bytes, status)
  values (tests.id('ws_a'), tests.id('a_contributor'), tests.id('ws_a')::text || '/new/file.png', 'file.png', 'image/png', 'image', 10, 'ready')$$),
  'error:42501', 'media_assets: status cannot be chosen on insert');

-- update: publishers all, contributor own, viewer none
select is(tests.run_as(u, format($$update public.media_assets set alt_text = 'alt' where id = tests.id(%L)$$, asset)),
  expected, format('media_assets: update of %s by %s -> %s', asset, u, expected))
from (values
  ('a_owner', 'a_media_contributor', 'rows:1'), ('a_admin', 'a_media_contributor', 'rows:1'),
  ('a_editor', 'a_media_contributor', 'rows:1'), ('a_contributor', 'a_media_contributor', 'rows:1'),
  ('a_contributor', 'a_media_editor', 'rows:0'), ('a_viewer', 'a_media_editor', 'rows:0'),
  ('a_viewer', 'a_media_contributor', 'rows:0')) t (u, asset, expected);
select is(tests.run_as('a_editor', format($$update public.media_assets set %s where id = tests.id('a_media_editor')$$, c)),
  'error:42501', format('media_assets: column is fixed after upload (%s)', c))
from unnest(array[$$storage_path = 'x'$$, $$bucket = 'avatars'$$, $$workspace_id = tests.id('ws_b')$$, $$uploaded_by = null$$]) c;

-- delete: publishers all, contributor own, viewer none (unattached copies)
insert into public.media_assets (id, workspace_id, uploaded_by, storage_path, file_name, mime_type, kind, size_bytes)
values
  (tests.remember('a_media_free_contrib', gen_random_uuid()), tests.id('ws_a'), tests.id('a_contributor'),
   tests.id('ws_a')::text || '/free-1/a.png', 'a.png', 'image/png', 'image', 1),
  (tests.remember('a_media_free_editor', gen_random_uuid()), tests.id('ws_a'), tests.id('a_editor'),
   tests.id('ws_a')::text || '/free-2/a.png', 'a.png', 'image/png', 'image', 1);
select is(tests.run_as(u, format($$delete from public.media_assets where id = tests.id(%L)$$, asset)),
  expected, format('media_assets: delete of %s by %s -> %s', asset, u, expected))
from (values
  ('a_owner', 'a_media_free_contrib', 'rows:1'), ('a_admin', 'a_media_free_contrib', 'rows:1'),
  ('a_editor', 'a_media_free_contrib', 'rows:1'), ('a_contributor', 'a_media_free_contrib', 'rows:1'),
  ('a_contributor', 'a_media_free_editor', 'rows:0'), ('a_viewer', 'a_media_free_contrib', 'rows:0')) t (u, asset, expected);
select is(tests.run_as('a_editor', $$delete from public.media_assets where id = tests.id('a_media_editor')$$),
  'error:23503', 'media_assets: an asset used by a post cannot be hard-deleted');
select is(tests.run_as('a_editor', $$update public.media_assets set deleted_at = now() where id = tests.id('a_media_editor')$$),
  'rows:1', 'media_assets: soft delete is an update');
select throws_ok($$insert into public.media_assets (workspace_id, storage_path, file_name, mime_type, kind, size_bytes)
  select workspace_id, storage_path, 'dup.png', 'image/png', 'image', 1 from public.media_assets where id = tests.id('a_media_editor')$$,
  '23505', null, 'media_assets: storage_path is unique');

-- ===========================================================================
-- Storage policies (media: private, <workspace_id>/...; avatars: <user_id>/...)
-- ===========================================================================
-- Supabase blocks SQL deletes on storage tables (files must go through the
-- Storage API) unless this switch is set. The tests need plain SQL to reach
-- the delete policies, so it is switched on for this transaction only.
select set_config('storage.allow_delete_query', 'true', true);

insert into storage.objects (bucket_id, name) values
  ('media', tests.id('ws_a')::text || '/asset-1/a.png'),
  ('media', tests.id('ws_b')::text || '/asset-1/b.png'),
  ('avatars', tests.id('a_editor')::text || '/me.png');

select is(tests.run_as(u, $$select 1 from storage.objects where bucket_id = 'media'$$), expected,
  format('storage media: %s lists -> %s', u, expected))
from (values ('a_owner', 'rows:1'), ('a_viewer', 'rows:1'), ('b_owner', 'rows:1'), ('outsider', 'rows:0'), ('anon', 'rows:0')) t (u, expected);
select is(tests.run_as('b_owner', format($$select 1 from storage.objects where bucket_id = 'media' and name like %L$$, tests.id('ws_a')::text || '/%')),
  'rows:0', 'storage media: owner of B sees no file of A');

-- Migration 18: an upload needs a row the caller reserved for exactly that path.
insert into public.media_assets (workspace_id, uploaded_by, storage_path, file_name, mime_type, kind, size_bytes)
select tests.id('ws_a'), tests.id(u), tests.id('ws_a')::text || '/asset-2-' || u || '/new.png', 'new.png', 'image/png', 'image', 1
from unnest(array['a_owner', 'a_admin', 'a_editor', 'a_contributor']) u;

select is(tests.run_as(u, format($$insert into storage.objects (bucket_id, name) values ('media', %L)$$,
                                 tests.id('ws_a')::text || '/asset-2-' || u || '/new.png')),
  expected, format('storage media: upload into A by %s -> %s', u, expected))
from (values ('a_owner', 'rows:1'), ('a_admin', 'rows:1'), ('a_editor', 'rows:1'), ('a_contributor', 'rows:1'),
             ('a_viewer', 'error:42501'), ('b_owner', 'error:42501'), ('outsider', 'error:42501'), ('anon', 'error:42501')) t (u, expected);
select is(tests.run_as('a_owner', $$insert into storage.objects (bucket_id, name) values ('media', 'not-a-uuid/asset/new.png')$$),
  'error:42501', 'storage media: a path that does not start with a workspace id is refused');
select is(tests.run_as('a_owner', $$insert into storage.objects (bucket_id, name) values ('media', 'loose-file.png')$$),
  'error:42501', 'storage media: a file outside any workspace folder is refused');

select is(tests.run_as(u, format($$delete from storage.objects where bucket_id = 'media' and name = %L$$, tests.id('ws_a')::text || '/asset-1/a.png')),
  expected, format('storage media: delete in A by %s -> %s', u, expected))
from (values ('a_owner', 'rows:1'), ('a_admin', 'rows:1'), ('a_editor', 'rows:1'), ('a_contributor', 'rows:0'),
             ('a_viewer', 'rows:0'), ('b_owner', 'rows:0')) t (u, expected);

select is(tests.run_as('a_editor', format($$insert into storage.objects (bucket_id, name) values ('avatars', %L)$$, tests.id('a_editor')::text || '/new.png')),
  'rows:1', 'storage avatars: a user uploads into the own folder');
select is(tests.run_as('a_editor', format($$insert into storage.objects (bucket_id, name) values ('avatars', %L)$$, tests.id('a_owner')::text || '/new.png')),
  'error:42501', 'storage avatars: a user cannot upload into another user''s folder');
select is(tests.run_as('a_owner', format($$delete from storage.objects where bucket_id = 'avatars' and name = %L$$, tests.id('a_editor')::text || '/me.png')),
  'rows:0', 'storage avatars: a user cannot delete another user''s avatar');
select is(tests.run_as('a_editor', format($$delete from storage.objects where bucket_id = 'avatars' and name = %L$$, tests.id('a_editor')::text || '/me.png')),
  'rows:1', 'storage avatars: a user deletes the own avatar');
select is(tests.run_as('a_owner', $$insert into storage.objects (bucket_id, name) values ('other-bucket', 'x/y.png')$$) like 'error:%',
  true, 'storage: no policy covers other buckets');

select * from finish();
rollback;
