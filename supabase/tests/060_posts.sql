-- posts, post_variants, post_media: policy matrix, status guard,
-- create_post_with_variants.
begin;
select no_plan();

select tests.create_fixtures();

-- ===========================================================================
-- posts: select / insert
-- ===========================================================================
select is(tests.run_as(u, $$select 1 from public.posts$$), 'rows:3', format('posts: %s reads all posts of the workspace', u))
from unnest(array['a_owner', 'a_admin', 'a_editor', 'a_contributor', 'a_viewer']) u;

select is(tests.run_as(u, format($$insert into public.posts (workspace_id, author_id, content) values (tests.id('ws_a'), tests.id(%L), 'new')$$, u)),
  expected, format('posts: insert by %s -> %s', u, expected))
from (values ('a_owner', 'rows:1'), ('a_admin', 'rows:1'), ('a_editor', 'rows:1'),
             ('a_contributor', 'rows:1'), ('a_viewer', 'error:42501')) t (u, expected);
select is(tests.run_as('a_contributor', $$insert into public.posts (workspace_id, author_id, content) values (tests.id('ws_a'), tests.id('a_editor'), 'x')$$),
  'error:42501', 'posts: author_id must be the caller');
select is(tests.run_as('a_editor', format($$insert into public.posts (workspace_id, author_id, content, %s) values (tests.id('ws_a'), tests.id('a_editor'), 'x', %s)$$, c, v)),
  'error:42501', format('posts: %s cannot be set on insert', c))
from (values ('status', $$'scheduled'$$), ('published_at', 'now()'), ('approved_by', $$tests.id('a_editor')$$), ('approved_at', 'now()')) t (c, v);

-- ===========================================================================
-- posts: update
-- ===========================================================================
select is(tests.run_as(u, format($$update public.posts set title = 'edited' where id = tests.id(%L)$$, post)),
  expected, format('posts: update of %s by %s -> %s', post, u, expected))
from (values
  ('a_owner', 'a_post_contributor', 'rows:1'), ('a_admin', 'a_post_contributor', 'rows:1'),
  ('a_editor', 'a_post_contributor', 'rows:1'), ('a_contributor', 'a_post_contributor', 'rows:1'),
  ('a_contributor', 'a_post_editor', 'rows:0'), ('a_viewer', 'a_post_contributor', 'rows:0'),
  ('a_viewer', 'a_post_editor', 'rows:0'), ('a_editor', 'a_post_scheduled', 'rows:1')) t (u, post, expected);

select is(tests.run_as('a_editor', format($$update public.posts set %s where id = tests.id('a_post_editor')$$, c)),
  'error:42501', format('posts: column not writable with a user session (%s)', c))
from unnest(array[$$published_at = now()$$, $$approved_by = tests.id('a_editor')$$, $$approved_at = now()$$,
                  $$author_id = tests.id('a_owner')$$, $$workspace_id = tests.id('ws_b')$$, $$source = 'ai'$$]) c;

-- A contributor loses write access once the post left draft / pending approval.
update public.posts set status = 'approved' where id = tests.id('a_post_contributor');
select is(tests.run_as('a_contributor', $$update public.posts set title = 'late edit' where id = tests.id('a_post_contributor')$$),
  'rows:0', 'posts: a contributor cannot edit the own post after approval');
select is(tests.run_as('a_contributor', $$delete from public.posts where id = tests.id('a_post_contributor')$$),
  'rows:0', 'posts: a contributor cannot delete the own post after approval');
update public.posts set status = 'draft' where id = tests.id('a_post_contributor');

-- ===========================================================================
-- posts: status guard
-- ===========================================================================
select is(tests.run_as('a_contributor', $$update public.posts set status = 'pending_approval' where id = tests.id('a_post_contributor')$$),
  'rows:1', 'status: a contributor submits the own draft for approval');
select is(tests.run_as(u, $$update public.posts set status = 'approved' where id = tests.id('a_post_contributor')$$),
  expected, format('status: draft -> approved by %s -> %s', u, expected))
from (values ('a_owner', 'error:42501'), ('a_admin', 'error:42501'), ('a_editor', 'error:42501'),
             ('a_contributor', 'error:42501'), ('a_viewer', 'rows:0')) t (u, expected);

select is(tests.run_as(u, format($$update public.posts set status = %L where id = tests.id('a_post_editor')$$, s)),
  'error:42501', format('status: %s cannot set %s directly', u, s))
from unnest(array['a_owner', 'a_editor']) u,
     unnest(array['scheduled', 'publishing', 'published', 'partially_published', 'failed', 'cancelled']) s;
select is(tests.run_as('a_editor', $$update public.posts set status = 'draft' where id = tests.id('a_post_scheduled')$$),
  'error:42501', 'status: a scheduled post cannot be pulled back to draft directly (cancel_scheduled_post only)');

select is(tests.exec_as('a_contributor', $$update public.posts set status = 'pending_approval' where id = tests.id('a_post_contributor')$$),
  'rows:1', 'status: submit (kept)');
select is(tests.run_as('a_contributor', $$update public.posts set status = 'approved' where id = tests.id('a_post_contributor')$$),
  'error:42501', 'status: a contributor cannot approve the own post');
select is(tests.run_as('a_contributor', $$update public.posts set status = 'draft' where id = tests.id('a_post_contributor')$$),
  'rows:1', 'status: a contributor withdraws the own submission');
select is(tests.run_as_msg('a_editor', $$update public.posts set status = 'approved' where id = tests.id('a_post_contributor')$$),
  'error:FORBIDDEN:post_status_transition', 'status: an editor cannot approve with a table update (approve_post only)');
select is(tests.exec_as('a_editor', $$select public.approve_post(tests.id('a_post_contributor'))$$),
  'rows:1', 'status: an editor approves through approve_post (kept)');
select is(
  (select row(p.status, p.approved_by, p.approved_at is not null)::text from public.posts p where p.id = tests.id('a_post_contributor')),
  row('approved', tests.id('a_editor'), true)::text, 'status: approval records who approved and when');
select is(tests.exec_as('a_editor', $$update public.posts set status = 'draft' where id = tests.id('a_post_contributor')$$),
  'rows:1', 'status: an editor sends an approved post back to draft');
select is(
  (select row(p.status, p.approved_by, p.approved_at)::text from public.posts p where p.id = tests.id('a_post_contributor')),
  row('draft', null::uuid, null::timestamptz)::text, 'status: sending back clears the approval');

-- ===========================================================================
-- posts: delete
-- ===========================================================================
select is(tests.run_as(u, format($$delete from public.posts where id = tests.id(%L)$$, post)),
  expected, format('posts: delete of %s by %s -> %s', post, u, expected))
from (values
  ('a_owner', 'a_post_contributor', 'rows:1'), ('a_admin', 'a_post_contributor', 'rows:1'),
  ('a_editor', 'a_post_contributor', 'rows:1'), ('a_contributor', 'a_post_contributor', 'rows:1'),
  ('a_contributor', 'a_post_editor', 'rows:0'), ('a_viewer', 'a_post_contributor', 'rows:0')) t (u, post, expected);
select is(tests.run_as('a_contributor', $$update public.posts set deleted_at = now() where id = tests.id('a_post_contributor')$$),
  'rows:1', 'posts: soft delete of the own draft by a contributor');

-- ===========================================================================
-- post_variants
-- ===========================================================================
select is(tests.run_as(u, $$select 1 from public.post_variants$$), 'rows:3', format('post_variants: %s reads', u))
from unnest(array['a_owner', 'a_viewer']) u;

select is(tests.run_as(u, format($$insert into public.post_variants (workspace_id, post_id, social_account_id)
  values (tests.id('ws_a'), tests.id(%L), tests.id('a_account2'))$$, post)),
  expected, format('post_variants: insert on %s by %s -> %s', post, u, expected))
from (values
  ('a_owner', 'a_post_contributor', 'rows:1'), ('a_admin', 'a_post_contributor', 'rows:1'),
  ('a_editor', 'a_post_contributor', 'rows:1'), ('a_contributor', 'a_post_contributor', 'rows:1'),
  ('a_contributor', 'a_post_editor', 'error:42501'), ('a_viewer', 'a_post_contributor', 'error:42501')) t (u, post, expected);

select is(tests.exec_as('a_contributor', $$insert into public.post_variants (workspace_id, post_id, social_account_id, content)
  values (tests.id('ws_a'), tests.id('a_post_contributor'), tests.id('a_account2'), 'LinkedIn version')$$),
  'rows:1', 'post_variants: a contributor adds a variant to the own draft (kept)');
select is(
  (select row(pv.platform, pv.status)::text from public.post_variants pv
   where pv.post_id = tests.id('a_post_contributor') and pv.social_account_id = tests.id('a_account2')),
  row('linkedin', 'pending')::text, 'post_variants: platform is copied from the account, status starts pending');
select is(tests.run_as('a_contributor', $$insert into public.post_variants (workspace_id, post_id, social_account_id)
  values (tests.id('ws_a'), tests.id('a_post_contributor'), tests.id('a_account2'))$$),
  'error:23505', 'post_variants: one variant per post and account');

select is(tests.run_as(u, format($$update public.post_variants set content = 'edited' where id = tests.id(%L)$$, variant)),
  expected, format('post_variants: update of %s by %s -> %s', variant, u, expected))
from (values
  ('a_owner', 'a_variant_contributor', 'rows:1'), ('a_editor', 'a_variant_contributor', 'rows:1'),
  ('a_contributor', 'a_variant_contributor', 'rows:1'), ('a_contributor', 'a_variant_editor', 'rows:0'),
  ('a_viewer', 'a_variant_contributor', 'rows:0')) t (u, variant, expected);
select is(tests.run_as('a_owner', format($$update public.post_variants set %s where id = tests.id('a_variant_editor')$$, c)),
  'error:42501', format('post_variants: result column is server-only (%s)', c))
from unnest(array[$$status = 'published'$$, $$external_post_id = 'fake'$$, $$external_post_url = 'https://x.test'$$,
                  $$published_at = now()$$, $$error_code = null$$, $$platform = 'x'$$, $$social_account_id = tests.id('a_account2')$$]) c;
select is(tests.run_as('a_owner', $$insert into public.post_variants (workspace_id, post_id, social_account_id, status)
  values (tests.id('ws_a'), tests.id('a_post_editor'), tests.id('a_account2'), 'published')$$),
  'error:42501', 'post_variants: status cannot be set on insert');

select is(tests.run_as(u, format($$delete from public.post_variants where id = tests.id(%L)$$, variant)),
  expected, format('post_variants: delete of %s by %s -> %s', variant, u, expected))
from (values
  ('a_owner', 'a_variant_contributor', 'rows:1'), ('a_editor', 'a_variant_contributor', 'rows:1'),
  ('a_contributor', 'a_variant_contributor', 'rows:1'), ('a_contributor', 'a_variant_editor', 'rows:0'),
  ('a_viewer', 'a_variant_contributor', 'rows:0')) t (u, variant, expected);

-- ===========================================================================
-- post_media
-- ===========================================================================
select is(tests.run_as(u, $$select 1 from public.post_media$$), 'rows:2', format('post_media: %s reads', u))
from unnest(array['a_owner', 'a_viewer']) u;

select is(tests.run_as(u, format($$insert into public.post_media (workspace_id, post_id, media_asset_id, position)
  values (tests.id('ws_a'), tests.id(%L), tests.id('a_media_editor'), 3)$$, post)),
  expected, format('post_media: insert on %s by %s -> %s', post, u, expected))
from (values
  ('a_owner', 'a_post_contributor', 'rows:1'), ('a_admin', 'a_post_contributor', 'rows:1'),
  ('a_editor', 'a_post_contributor', 'rows:1'), ('a_contributor', 'a_post_contributor', 'rows:1'),
  ('a_contributor', 'a_post_editor', 'error:42501'), ('a_viewer', 'a_post_contributor', 'error:42501')) t (u, post, expected);
select is(tests.run_as('a_editor', $$insert into public.post_media (workspace_id, post_id, media_asset_id, position)
  values (tests.id('ws_a'), tests.id('a_post_contributor'), tests.id('a_media_editor'), 0)$$),
  'error:23505', 'post_media: one item per position (post-level, variant null)');

select is(tests.run_as(u, format($$update public.post_media set alt_text = 'alt' where id = tests.id(%L)$$, item)),
  expected, format('post_media: update of %s by %s -> %s', item, u, expected))
from (values
  ('a_editor', 'a_post_media_contributor', 'rows:1'), ('a_contributor', 'a_post_media_contributor', 'rows:1'),
  ('a_contributor', 'a_post_media_editor', 'rows:0'), ('a_viewer', 'a_post_media_contributor', 'rows:0')) t (u, item, expected);
select is(tests.run_as('a_editor', $$update public.post_media set media_asset_id = tests.id('a_media_contributor') where id = tests.id('a_post_media_editor')$$),
  'error:42501', 'post_media: the asset of an item is fixed');

select is(tests.run_as(u, format($$delete from public.post_media where id = tests.id(%L)$$, item)),
  expected, format('post_media: delete of %s by %s -> %s', item, u, expected))
from (values
  ('a_editor', 'a_post_media_contributor', 'rows:1'), ('a_contributor', 'a_post_media_contributor', 'rows:1'),
  ('a_contributor', 'a_post_media_editor', 'rows:0'), ('a_viewer', 'a_post_media_contributor', 'rows:0')) t (u, item, expected);

-- ===========================================================================
-- create_post_with_variants
-- ===========================================================================
select is(tests.run_as_msg('anon', $$select public.create_post_with_variants(tests.id('ws_a'), '{}'::jsonb)$$) like 'error:permission denied%',
  true, 'create_post_with_variants: anon cannot call it');
select is(tests.run_as_msg('a_viewer', $$select public.create_post_with_variants(tests.id('ws_a'), '{"content": "x"}'::jsonb)$$),
  'error:FORBIDDEN:role_not_allowed', 'create_post_with_variants: a viewer is refused');
select is(tests.run_as_msg('a_editor', $$select public.create_post_with_variants(tests.id('ws_a'), '[]'::jsonb)$$),
  'error:VALIDATION:payload_not_object', 'create_post_with_variants: payload must be an object');
select is(tests.run_as_msg('a_editor', $$select public.create_post_with_variants(tests.id('ws_a'), '{"variants": {}}'::jsonb)$$),
  'error:VALIDATION:variants_not_array', 'create_post_with_variants: variants must be an array');
select is(tests.run_as_msg('a_editor', $$select public.create_post_with_variants(tests.id('ws_a'), '{"source": "magic"}'::jsonb)$$),
  'error:VALIDATION:source_unknown', 'create_post_with_variants: unknown source');
select is(tests.run_as_msg('a_editor', format($$select public.create_post_with_variants(tests.id('ws_a'), %L::jsonb)$$,
    jsonb_build_object('content', 'x', 'variants', jsonb_build_array(jsonb_build_object('social_account_id', tests.id('b_account')))))),
  'error:VALIDATION:variant_account_unknown', 'create_post_with_variants: an account of another workspace is refused');
select is(tests.run_as_msg('a_editor', format($$select public.create_post_with_variants(tests.id('ws_a'), %L::jsonb)$$,
    jsonb_build_object('content', 'x', 'variants', jsonb_build_array(jsonb_build_object('social_account_id', 'nonsense'))))),
  'error:VALIDATION:variant_account_unknown', 'create_post_with_variants: a malformed account id is refused');
select is(tests.run_as_msg('a_editor', format($$select public.create_post_with_variants(tests.id('ws_a'), %L::jsonb)$$,
    jsonb_build_object('content', 'x', 'variants', jsonb_build_array(
      jsonb_build_object('social_account_id', tests.id('a_account')),
      jsonb_build_object('social_account_id', tests.id('a_account')))))),
  'error:VALIDATION:variant_account_duplicate', 'create_post_with_variants: the same account twice is refused');
select is(tests.run_as_msg('a_editor', format($$select public.create_post_with_variants(tests.id('ws_a'), %L::jsonb)$$,
    jsonb_build_object('content', 'x', 'media', jsonb_build_array(jsonb_build_object('media_asset_id', tests.id('b_media_editor')))))),
  'error:VALIDATION:media_asset_unknown', 'create_post_with_variants: a media asset of another workspace is refused');
select is(tests.run_as_msg('a_editor', format($$select public.create_post_with_variants(tests.id('ws_a'), %L::jsonb)$$,
    jsonb_build_object('content', 'x', 'media', jsonb_build_array(
      jsonb_build_object('media_asset_id', tests.id('a_media_editor'), 'variant_social_account_id', tests.id('a_account2')))))),
  'error:VALIDATION:media_variant_unknown', 'create_post_with_variants: media for a variant that is not in the post is refused');
select is(tests.run_as_msg('a_editor', format($$select public.create_post_with_variants(tests.id('ws_a'), %L::jsonb)$$,
    jsonb_build_object('content', 'x', 'ai_generation_id', tests.id('b_generation')))),
  'error:VALIDATION:ai_generation_unknown', 'create_post_with_variants: an AI generation of another workspace is refused');

update public.social_accounts set status = 'disconnected' where id = tests.id('a_account2');
select is(tests.run_as_msg('a_editor', format($$select public.create_post_with_variants(tests.id('ws_a'), %L::jsonb)$$,
    jsonb_build_object('content', 'x', 'variants', jsonb_build_array(jsonb_build_object('social_account_id', tests.id('a_account2')))))),
  'error:VALIDATION:variant_account_unknown', 'create_post_with_variants: a disconnected account is refused');
update public.social_accounts set status = 'active' where id = tests.id('a_account2');

select tests.authenticate_as('a_contributor');
select tests.remember('a_post_rpc', public.create_post_with_variants(
  tests.id('ws_a'),
  jsonb_build_object(
    'title', 'From RPC', 'content', 'Base text', 'link_url', 'https://example.test', 'campaign_label', 'spring',
    'variants', jsonb_build_array(
      jsonb_build_object('social_account_id', tests.id('a_account')),
      jsonb_build_object('social_account_id', tests.id('a_account2'), 'content', 'Custom', 'platform_options', jsonb_build_object('visibility', 'PUBLIC'))),
    'media', jsonb_build_array(
      jsonb_build_object('media_asset_id', tests.id('a_media_contributor')),
      jsonb_build_object('media_asset_id', tests.id('a_media_editor'), 'alt_text', 'Alt'),
      jsonb_build_object('media_asset_id', tests.id('a_media_editor'), 'position', 0, 'variant_social_account_id', tests.id('a_account2')))
  )));
select tests.clear_authentication();

select is(
  (select row(p.workspace_id, p.author_id, p.status, p.title, p.content, p.link_url, p.campaign_label, p.source)::text
   from public.posts p where p.id = tests.id('a_post_rpc')),
  row(tests.id('ws_a'), tests.id('a_contributor'), 'draft', 'From RPC', 'Base text', 'https://example.test', 'spring', 'manual')::text,
  'create_post_with_variants: the post is a draft owned by the caller');
select is(
  (select string_agg(pv.platform || ':' || pv.status || ':' || coalesce(pv.content, '-'), ',' order by pv.platform)
   from public.post_variants pv where pv.post_id = tests.id('a_post_rpc')),
  'facebook:pending:-,linkedin:pending:Custom', 'create_post_with_variants: one variant per account');
select is(
  (select string_agg(pm.position::text || ':' || case when pm.post_variant_id is null then 'post' else 'variant' end, ',' order by pm.post_variant_id nulls first, pm.position)
   from public.post_media pm where pm.post_id = tests.id('a_post_rpc')),
  '0:post,1:post,0:variant', 'create_post_with_variants: media order defaults to array order; variant media is linked to its variant');
select is(tests.run_as('a_contributor', $$update public.posts set content = 'edited' where id = tests.id('a_post_rpc')$$),
  'rows:1', 'create_post_with_variants: the author can go on editing the draft');

-- Atomicity: a bad media entry leaves no half-created post behind.
select is(tests.run_as_msg('a_editor', format($$select public.create_post_with_variants(tests.id('ws_a'), %L::jsonb)$$,
    jsonb_build_object('title', 'Half made', 'content', 'x',
      'variants', jsonb_build_array(jsonb_build_object('social_account_id', tests.id('a_account'))),
      'media', jsonb_build_array(jsonb_build_object('media_asset_id', gen_random_uuid()))))),
  'error:VALIDATION:media_asset_unknown', 'create_post_with_variants: fails as a whole');
select is((select count(*) from public.posts where title = 'Half made'), 0::bigint,
  'create_post_with_variants: nothing is left behind after a failure');

select * from finish();
rollback;
