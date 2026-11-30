-- Migration 17 (followups), part 2: analytics_top_posts, update_post_with_variants,
-- reject_post and the rejection columns.
begin;
select no_plan();

select tests.create_fixtures();

-- Runs one statement that returns a single jsonb value as the given user.
create function pg_temp.json_as(p_key text, p_sql text)
returns jsonb
language plpgsql
as $f$
declare
  v_value jsonb;
begin
  perform tests.authenticate_as(p_key);
  execute p_sql into v_value;
  perform tests.clear_authentication();
  return v_value;
end;
$f$;

-- The update payload used below: text only, variants and media as the fixtures have them.
create function tests.contrib_payload(p_content text)
returns jsonb
language sql
as $f$
  select jsonb_build_object(
    'title', 'Draft by contributor',
    'content', p_content,
    'variants', jsonb_build_array(jsonb_build_object('social_account_id', tests.id('a_account'))),
    'media', jsonb_build_array(jsonb_build_object('media_asset_id', tests.id('a_media_contributor'), 'position', 0))
  );
$f$;
grant execute on function tests.contrib_payload(text) to authenticated, service_role, anon;

-- ===========================================================================
-- Privileges and schema
-- ===========================================================================
select is(
  (select coalesce(string_agg(p.oid::regprocedure::text, ', ' order by p.oid::regprocedure::text), '')
   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname in ('update_post_with_variants', 'reject_post', 'analytics_top_posts')
     and (not has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))),
  '', 'the three new user RPCs are executable by authenticated and not by anon');
select is(
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname in ('update_post_with_variants', 'reject_post', 'analytics_top_posts')),
  3::bigint, 'the three new user RPCs exist');
select col_is_null('public', 'posts', 'rejection_reason', 'posts.rejection_reason is nullable');
select col_is_null('public', 'posts', 'rejected_by', 'posts.rejected_by is nullable');
select col_is_null('public', 'posts', 'rejected_at', 'posts.rejected_at is nullable');
select fk_ok('public', 'posts', 'rejected_by', 'public', 'profiles', 'id', 'posts.rejected_by references profiles');
select has_index('public', 'posts', 'posts_rejected_by_idx', 'posts.rejected_by is indexed');
select has_index('public', 'post_variants', 'post_variants_workspace_published_idx', 'post_variants: published index exists');

-- ===========================================================================
-- analytics_top_posts
-- ===========================================================================
-- Workspace A, November 2026:
--   contributor variant  published 10 Nov, snapshots 11 Nov (likes 1) and 15 Nov (likes 10, comments 5) -> 15
--   editor variant       published 12 Nov, snapshot 13 Nov (likes 50, shares 0)                         -> 50
--   scheduled variant    published 14 Nov, no snapshot                                                   -> unmeasured
--   variant on account2  published  5 Nov, snapshot with impressions only                                -> interactions null
--   second on account2   published  1 Oct (outside the range), likes 9999
-- Workspace B: one post published 20 Nov with 1000 likes.
update public.post_variants set status = 'published', published_at = '2026-11-10 12:00:00+00', content = 'Variant text'
where id = tests.id('a_variant_contributor');
update public.post_variants set status = 'published', published_at = '2026-11-12 12:00:00+00' where id = tests.id('a_variant_editor');
update public.post_variants set status = 'published', published_at = '2026-11-14 12:00:00+00' where id = tests.id('a_variant_scheduled');
insert into public.post_variants (id, workspace_id, post_id, social_account_id, platform, status, published_at)
values (tests.remember('a_variant_org', gen_random_uuid()), tests.id('ws_a'), tests.id('a_post_contributor'), tests.id('a_account2'), '',
        'published', '2026-11-05 12:00:00+00'),
       (tests.remember('a_variant_october', gen_random_uuid()), tests.id('ws_a'), tests.id('a_post_editor'), tests.id('a_account2'), '',
        'published', '2026-10-01 12:00:00+00');
update public.post_variants set status = 'published', published_at = '2026-11-20 12:00:00+00' where id = tests.id('b_variant_contributor');

insert into public.analytics_snapshots (workspace_id, social_account_id, post_variant_id, scope, platform, snapshot_date,
                                        impressions, likes, comments_count, shares, engagement_rate)
values (tests.id('ws_a'), tests.id('a_account'), tests.id('a_variant_contributor'), 'post', 'facebook', '2026-11-11', 100, 1, null, null, 0.01),
       (tests.id('ws_a'), tests.id('a_account'), tests.id('a_variant_contributor'), 'post', 'facebook', '2026-11-15', 400, 10, 5, null, 0.0375),
       (tests.id('ws_a'), tests.id('a_account'), tests.id('a_variant_editor'), 'post', 'facebook', '2026-11-13', 900, 50, null, 0, 0.05555),
       (tests.id('ws_a'), tests.id('a_account2'), tests.id('a_variant_org'), 'post', 'linkedin', '2026-11-06', 999, null, null, null, null),
       (tests.id('ws_a'), tests.id('a_account2'), tests.id('a_variant_october'), 'post', 'linkedin', '2026-10-02', 5, 9999, null, null, null),
       (tests.id('ws_b'), tests.id('b_account'), tests.id('b_variant_contributor'), 'post', 'facebook', '2026-11-21', 5, 1000, null, null, null);

select is(tests.run_as('anon', $$select public.analytics_top_posts(tests.id('ws_a'), '2026-11-01', '2026-11-30')$$),
  'error:42501', 'analytics_top_posts: anon cannot call it');

create temporary table top_a on commit drop as
select pg_temp.json_as('a_viewer', $$select public.analytics_top_posts(tests.id('ws_a'), '2026-11-01', '2026-11-30')$$) as result;

select is((select result ->> 'published_count' from top_a), '4', 'analytics_top_posts: counts every post published in the range');
select is((select result ->> 'unmeasured_count' from top_a), '1', 'analytics_top_posts: counts the post without a snapshot as unmeasured');
select is(
  (select string_agg(p ->> 'variant_id', ',' order by ord) from top_a, jsonb_array_elements(result -> 'posts') with ordinality t (p, ord)),
  concat_ws(',', tests.id('a_variant_editor'), tests.id('a_variant_contributor'), tests.id('a_variant_org')),
  'analytics_top_posts: ordered by interactions, a post without reported interactions last, unmeasured and out-of-range posts left out');
select is(
  (select string_agg(coalesce(p ->> 'interactions', 'null'), ',' order by ord) from top_a, jsonb_array_elements(result -> 'posts') with ordinality t (p, ord)),
  '50,15,null', 'analytics_top_posts: interactions are the sum of what was reported; nothing reported stays null');
select is(
  (select result -> 'posts' -> 1 from top_a) - 'post_id',
  jsonb_build_object(
    'variant_id', tests.id('a_variant_contributor'),
    'social_account_id', tests.id('a_account'),
    'platform', 'facebook',
    'account_name', 'Fixture Page a',
    'title', 'Draft by contributor',
    'text', 'Variant text',
    'published_at', '2026-11-10T12:00:00+00:00',
    'external_post_url', null,
    'snapshot_date', '2026-11-15',
    'impressions', 400, 'views', null, 'reach', null, 'likes', 10, 'comments_count', 5, 'shares', null,
    'saves', null, 'clicks', null, 'followers', null,
    'engagement_rate', 0.0375,
    'interactions', 15),
  'analytics_top_posts: a row carries the newest snapshot of the post, the label fields and null for unreported metrics');
select is((select result -> 'posts' -> 0 ->> 'text' from top_a), 'Fixture content',
  'analytics_top_posts: a variant without its own text shows the post''s text');
select is((select result -> 'posts' -> 0 ->> 'post_id' from top_a), tests.id('a_post_editor')::text,
  'analytics_top_posts: the post id is returned');

select is(
  pg_temp.json_as(u, $$select public.analytics_top_posts(tests.id('ws_a'), '2026-11-01', '2026-11-30')$$),
  (select result from top_a), format('analytics_top_posts: %s sees the same result', u))
from unnest(array['a_owner', 'a_admin', 'a_editor', 'a_contributor']) u;

-- Limit, account filter, range.
select is(
  pg_temp.json_as('a_viewer', $$select public.analytics_top_posts(tests.id('ws_a'), '2026-11-01', '2026-11-30', null, 1)$$),
  (select jsonb_build_object('published_count', 4, 'unmeasured_count', 1, 'posts', jsonb_build_array(result -> 'posts' -> 0)) from top_a),
  'analytics_top_posts: the limit cuts the list after ranking, the counts still cover the whole range');
select is(
  jsonb_array_length(pg_temp.json_as('a_viewer', $$select public.analytics_top_posts(tests.id('ws_a'), '2026-11-01', '2026-11-30', null, 0)$$) -> 'posts'),
  1, 'analytics_top_posts: a limit below 1 is treated as 1');
select is(
  jsonb_array_length(pg_temp.json_as('a_viewer', $$select public.analytics_top_posts(tests.id('ws_a'), '2026-11-01', '2026-11-30', '{}', 100000)$$) -> 'posts'),
  3, 'analytics_top_posts: an empty account list means every account');
select is(
  pg_temp.json_as('a_viewer', $$select public.analytics_top_posts(tests.id('ws_a'), '2026-11-01', '2026-11-30', array[tests.id('a_account2')])$$)
    #>> '{posts,0,variant_id}',
  tests.id('a_variant_org')::text, 'analytics_top_posts: the account filter keeps only that account''s posts');
select is(
  pg_temp.json_as('a_viewer', $$select public.analytics_top_posts(tests.id('ws_a'), '2026-11-01', '2026-11-30', array[tests.id('a_account2')])$$)
    - 'posts',
  '{"published_count": 1, "unmeasured_count": 0}'::jsonb, 'analytics_top_posts: the counts follow the account filter');
select is(
  pg_temp.json_as('a_viewer', $$select public.analytics_top_posts(tests.id('ws_a'), '2026-11-01', '2026-11-30', array[tests.id('b_account')])$$),
  '{"published_count": 0, "unmeasured_count": 0, "posts": []}'::jsonb,
  'analytics_top_posts: an account of another workspace matches nothing');
select is(
  pg_temp.json_as('a_viewer', $$select public.analytics_top_posts(tests.id('ws_a'), '2026-10-01', '2026-10-31')$$) #>> '{posts,0,interactions}',
  '9999', 'analytics_top_posts: another range shows that range''s posts');
select is(
  pg_temp.json_as('a_viewer', $$select public.analytics_top_posts(tests.id('ws_a'), '2026-11-11', '2026-11-12')$$) - 'posts',
  '{"published_count": 1, "unmeasured_count": 0}'::jsonb, 'analytics_top_posts: the range is inclusive in UTC days');
select is(
  pg_temp.json_as('a_viewer', $$select public.analytics_top_posts(tests.id('ws_a'), '2025-01-01', '2025-01-31')$$),
  '{"published_count": 0, "unmeasured_count": 0, "posts": []}'::jsonb, 'analytics_top_posts: a range without posts is empty, not null');
select is(
  pg_temp.json_as('a_viewer', $$select public.analytics_top_posts(tests.id('ws_a'), '2020-01-01', '2026-11-30')$$),
  '{"published_count": 0, "unmeasured_count": 0, "posts": []}'::jsonb, 'analytics_top_posts: a range of more than two years returns nothing');
select is(
  pg_temp.json_as('a_viewer', $$select public.analytics_top_posts(tests.id('ws_a'), '2026-11-30', '2026-11-01')$$),
  '{"published_count": 0, "unmeasured_count": 0, "posts": []}'::jsonb, 'analytics_top_posts: a reversed range returns nothing');

-- Isolation.
select is(
  pg_temp.json_as(u, $$select public.analytics_top_posts(tests.id('ws_a'), '2026-11-01', '2026-11-30')$$),
  null::jsonb, format('analytics_top_posts: %s gets null for workspace A', u))
from unnest(array['outsider', 'b_owner', 'b_viewer', 'unverified']) u;
-- Security invoker: the secret key has no access to the membership helper, like dashboard_summary.
select is(tests.run_as('service_role', $$select public.analytics_top_posts(tests.id('ws_a'), '2026-11-01', '2026-11-30')$$),
  'error:42501', 'analytics_top_posts: is a members-only function, not a server function');
select is(
  pg_temp.json_as('b_viewer', $$select public.analytics_top_posts(tests.id('ws_b'), '2026-11-01', '2026-11-30')$$) #>> '{posts,0,variant_id}',
  tests.id('b_variant_contributor')::text, 'analytics_top_posts: a member of B sees B''s post');
select is(
  pg_temp.json_as('b_viewer', $$select public.analytics_top_posts(tests.id('ws_b'), '2026-11-01', '2026-11-30')$$) - 'posts',
  '{"published_count": 1, "unmeasured_count": 0}'::jsonb, 'analytics_top_posts: B''s counts do not include A''s posts');
update public.workspace_members set status = 'suspended' where id = tests.id('a_member_viewer');
select is(
  pg_temp.json_as('a_viewer', $$select public.analytics_top_posts(tests.id('ws_a'), '2026-11-01', '2026-11-30')$$),
  null::jsonb, 'analytics_top_posts: a suspended member gets null');
update public.workspace_members set status = 'active' where id = tests.id('a_member_viewer');

-- Put the posts back to what the post tests below expect.
delete from public.analytics_snapshots where post_variant_id is not null;
delete from public.post_variants where id in (tests.id('a_variant_org'), tests.id('a_variant_october'));
update public.post_variants set status = 'pending', published_at = null, content = null
where id in (tests.id('a_variant_contributor'), tests.id('a_variant_editor'), tests.id('b_variant_contributor'));
update public.post_variants set status = 'scheduled', published_at = null where id = tests.id('a_variant_scheduled');

-- ===========================================================================
-- update_post_with_variants: who may call it
-- ===========================================================================
select is(tests.run_as('anon', $$select public.update_post_with_variants(tests.id('a_post_contributor'), tests.contrib_payload('x'))$$),
  'error:42501', 'update_post_with_variants: anon cannot call it');
select is(tests.run_as_msg('service_role', $$select public.update_post_with_variants(tests.id('a_post_contributor'), tests.contrib_payload('x'))$$),
  'error:UNAUTHENTICATED', 'update_post_with_variants: needs a user; the secret key alone is refused');
select is(tests.run_as_msg(u, $$select public.update_post_with_variants(tests.id('a_post_contributor'), tests.contrib_payload('x'))$$),
  'error:NOT_FOUND:post_not_found', format('update_post_with_variants: %s gets NOT_FOUND for a post of workspace A', u))
from unnest(array['outsider', 'b_owner', 'b_editor', 'unverified']) u;
select is(tests.run_as_msg('a_viewer', $$select public.update_post_with_variants(tests.id('a_post_contributor'), tests.contrib_payload('x'))$$),
  'error:FORBIDDEN:role_not_allowed', 'update_post_with_variants: a viewer is refused');
select is(tests.run_as(u, $$select public.update_post_with_variants(tests.id('a_post_contributor'), tests.contrib_payload('x'))$$),
  'rows:1', format('update_post_with_variants: %s may edit the contributor''s draft', u))
from unnest(array['a_owner', 'a_admin', 'a_editor', 'a_contributor']) u;
select is(tests.run_as_msg('a_contributor', $$select public.update_post_with_variants(tests.id('a_post_editor'), tests.contrib_payload('x'))$$),
  'error:FORBIDDEN:not_post_author', 'update_post_with_variants: a contributor cannot edit somebody else''s post');
select is(tests.run_as_msg('a_editor', $$select public.update_post_with_variants(gen_random_uuid(), tests.contrib_payload('x'))$$),
  'error:NOT_FOUND:post_not_found', 'update_post_with_variants: an unknown post is NOT_FOUND');

-- ===========================================================================
-- update_post_with_variants: version check
-- ===========================================================================
select is(
  tests.run_as_msg('a_editor', $$select public.update_post_with_variants(tests.id('a_post_contributor'), tests.contrib_payload('stale'),
    (select updated_at - interval '1 second' from public.posts where id = tests.id('a_post_contributor')))$$),
  'error:CONFLICT:stale_version', 'update_post_with_variants: a stale version token is refused with CONFLICT');
select is((select content from public.posts where id = tests.id('a_post_contributor')), 'Fixture content',
  'update_post_with_variants: a stale save changes nothing');

-- A save with the right token; unchanged variants and media keep their rows.
select is(
  tests.exec_as('a_contributor', $$do $do$
    declare v_returned timestamptz;
    begin
      v_returned := public.update_post_with_variants(tests.id('a_post_contributor'), tests.contrib_payload('Text only'),
        (select updated_at from public.posts where id = tests.id('a_post_contributor')));
      if v_returned is distinct from (select updated_at from public.posts where id = tests.id('a_post_contributor')) then
        raise exception 'returned % but stored %', v_returned, (select updated_at from public.posts where id = tests.id('a_post_contributor'));
      end if;
    end $do$ $$),
  'rows:0', 'update_post_with_variants: the right token saves and the new posts.updated_at is returned');
select is((select content from public.posts where id = tests.id('a_post_contributor')), 'Text only',
  'update_post_with_variants: the text was saved');
select is(
  (select row(pv.id, pv.status, pv.platform)::text from public.post_variants pv where pv.post_id = tests.id('a_post_contributor')),
  row(tests.id('a_variant_contributor'), 'pending', 'facebook')::text,
  'update_post_with_variants: an unchanged variant keeps its row, status and platform');
select is(
  (select row(pm.id, pm.position)::text from public.post_media pm where pm.post_id = tests.id('a_post_contributor')),
  row(tests.id('a_post_media_contributor'), 0)::text,
  'update_post_with_variants: unchanged media keep their rows');
select is(
  (select row(author_id, status, source)::text from public.posts where id = tests.id('a_post_contributor')),
  row(tests.id('a_contributor'), 'draft', 'manual')::text,
  'update_post_with_variants: author, status and source do not change');

-- ===========================================================================
-- update_post_with_variants: variants and media
-- ===========================================================================
select is(
  tests.exec_as('a_editor', $$select public.update_post_with_variants(tests.id('a_post_contributor'), jsonb_build_object(
    'title', 'New title', 'content', 'New text', 'link_url', 'https://example.test/x', 'campaign_label', 'spring',
    'source', 'automation', 'ai_generation_id', tests.id('b_generation'),
    'variants', jsonb_build_array(
      jsonb_build_object('social_account_id', tests.id('a_account'), 'content', 'For Facebook'),
      jsonb_build_object('social_account_id', tests.id('a_account2'), 'platform_options', jsonb_build_object('articleTitle', 'Hi'))),
    'media', jsonb_build_array(
      jsonb_build_object('media_asset_id', tests.id('a_media_editor'), 'alt_text', 'A cat'),
      jsonb_build_object('media_asset_id', tests.id('a_media_contributor'), 'variant_social_account_id', tests.id('a_account2')))))$$),
  'rows:1', 'update_post_with_variants: a publisher saves post, variants and media of somebody else''s draft');
select is(
  (select row(title, content, link_url, campaign_label, source, ai_generation_id, author_id)::text from public.posts where id = tests.id('a_post_contributor')),
  row('New title', 'New text', 'https://example.test/x', 'spring', 'manual', null::uuid, tests.id('a_contributor'))::text,
  'update_post_with_variants: base fields are saved; source, AI link and author are not writable through the payload');
select is(
  (select string_agg(pv.platform || ':' || coalesce(pv.content, '-') || ':' || pv.platform_options::text || ':' || pv.status, ' | ' order by pv.platform)
   from public.post_variants pv where pv.post_id = tests.id('a_post_contributor')),
  'facebook:For Facebook:{}:pending | linkedin:-:{"articleTitle": "Hi"}:pending',
  'update_post_with_variants: the existing variant is updated and the new one is inserted with its platform');
select is(
  (select id from public.post_variants where post_id = tests.id('a_post_contributor') and social_account_id = tests.id('a_account')),
  tests.id('a_variant_contributor'), 'update_post_with_variants: an existing variant keeps its id');
select is(
  (select string_agg(coalesce(sa.platform, 'all') || ':' || pm.position || ':' || coalesce(pm.alt_text, '-'), ' | ' order by pm.post_variant_id nulls first)
   from public.post_media pm
   left join public.post_variants pv on pv.id = pm.post_variant_id
   left join public.social_accounts sa on sa.id = pv.social_account_id
   where pm.post_id = tests.id('a_post_contributor')),
  'all:0:A cat | linkedin:1:-', 'update_post_with_variants: media are rewritten, per variant where asked, positions from the list order');

-- Removing an account removes its variant and the media attached to it.
select is(
  tests.exec_as('a_editor', $$select public.update_post_with_variants(tests.id('a_post_contributor'), jsonb_build_object(
    'content', 'New text',
    'variants', jsonb_build_array(jsonb_build_object('social_account_id', tests.id('a_account2'))),
    'media', '[]'::jsonb))$$),
  'rows:1', 'update_post_with_variants: an account can be removed');
select is(
  (select string_agg(pv.platform, ',') from public.post_variants pv where pv.post_id = tests.id('a_post_contributor')),
  'linkedin', 'update_post_with_variants: the removed account''s variant is gone');
select is((select count(*) from public.post_media where post_id = tests.id('a_post_contributor')), 0::bigint,
  'update_post_with_variants: an empty media list removes the media');
select is((select row(title, link_url, campaign_label)::text from public.posts where id = tests.id('a_post_contributor')),
  row(null::text, null::text, null::text)::text, 'update_post_with_variants: a field missing from the payload is cleared, as on creation');
select is(
  (select count(*) from public.post_variants where post_id in (tests.id('a_post_editor'), tests.id('a_post_scheduled'), tests.id('b_post_contributor'))),
  3::bigint, 'update_post_with_variants: other posts'' variants are untouched');

-- ===========================================================================
-- update_post_with_variants: atomicity and validation
-- ===========================================================================
create temporary table before_failure on commit drop as
select
  (select to_jsonb(p) from public.posts p where p.id = tests.id('a_post_editor')) as post,
  (select jsonb_agg(to_jsonb(pv) order by pv.id) from public.post_variants pv where pv.post_id = tests.id('a_post_editor')) as variants,
  (select jsonb_agg(to_jsonb(pm) order by pm.id) from public.post_media pm where pm.post_id = tests.id('a_post_editor')) as media;

-- The post row and the first variant are written before the second variant fails.
select is(
  tests.exec_as('a_editor', $$select public.update_post_with_variants(tests.id('a_post_editor'), jsonb_build_object(
    'title', 'MUST NOT STAY', 'content', 'MUST NOT STAY',
    'variants', jsonb_build_array(
      jsonb_build_object('social_account_id', tests.id('a_account'), 'content', 'MUST NOT STAY'),
      jsonb_build_object('social_account_id', tests.id('a_account2'), 'content', 'MUST NOT STAY'),
      jsonb_build_object('social_account_id', tests.id('b_account'))),
    'media', '[]'::jsonb))$$),
  'error:VALIDATION:variant_account_unknown', 'update_post_with_variants: an account of another workspace is refused');
select is(
  (select row(
     (select to_jsonb(p) from public.posts p where p.id = tests.id('a_post_editor')),
     (select jsonb_agg(to_jsonb(pv) order by pv.id) from public.post_variants pv where pv.post_id = tests.id('a_post_editor')),
     (select jsonb_agg(to_jsonb(pm) order by pm.id) from public.post_media pm where pm.post_id = tests.id('a_post_editor')))::text),
  (select row(post, variants, media)::text from before_failure),
  'update_post_with_variants: a failing variant leaves the post, its variants and its media untouched');

-- Variants are written, then a media item fails.
select is(
  tests.exec_as('a_editor', $$select public.update_post_with_variants(tests.id('a_post_editor'), jsonb_build_object(
    'content', 'MUST NOT STAY',
    'variants', jsonb_build_array(jsonb_build_object('social_account_id', tests.id('a_account2'))),
    'media', jsonb_build_array(jsonb_build_object('media_asset_id', tests.id('b_media_editor')))))$$),
  'error:VALIDATION:media_asset_unknown', 'update_post_with_variants: a file of another workspace is refused');
select is(
  (select row(
     (select to_jsonb(p) from public.posts p where p.id = tests.id('a_post_editor')),
     (select jsonb_agg(to_jsonb(pv) order by pv.id) from public.post_variants pv where pv.post_id = tests.id('a_post_editor')),
     (select jsonb_agg(to_jsonb(pm) order by pm.id) from public.post_media pm where pm.post_id = tests.id('a_post_editor')))::text),
  (select row(post, variants, media)::text from before_failure),
  'update_post_with_variants: a failing media item leaves everything untouched, including the variant that was to be removed');

select is(
  tests.run_as_msg('a_editor', format($$select public.update_post_with_variants(tests.id('a_post_editor'), %L::jsonb)$$, payload)),
  expected, format('update_post_with_variants: %s', label))
from (values
  ('null', 'error:VALIDATION:payload_not_object', 'the payload must be an object'),
  ('[]', 'error:VALIDATION:payload_not_object', 'an array is not a payload'),
  ('{"variants": {}}', 'error:VALIDATION:variants_not_array', 'variants must be an array'),
  ('{"media": "x"}', 'error:VALIDATION:media_not_array', 'media must be an array'),
  ('{"variants": [{"social_account_id": "nope"}]}', 'error:VALIDATION:variant_account_unknown', 'a variant needs an account id'),
  ('{"media": [{"media_asset_id": "nope"}]}', 'error:VALIDATION:media_asset_unknown', 'a media item needs an asset id')
) t (payload, expected, label);
select is(
  tests.run_as_msg('a_editor', $$select public.update_post_with_variants(tests.id('a_post_editor'), jsonb_build_object(
    'variants', jsonb_build_array(
      jsonb_build_object('social_account_id', tests.id('a_account')),
      jsonb_build_object('social_account_id', tests.id('a_account')))))$$),
  'error:VALIDATION:variant_account_duplicate', 'update_post_with_variants: an account can be selected once');
select is(
  tests.run_as_msg('a_editor', $$select public.update_post_with_variants(tests.id('a_post_editor'), jsonb_build_object(
    'variants', jsonb_build_array(jsonb_build_object('social_account_id', tests.id('a_account'), 'platform_options', '[]'::jsonb))))$$),
  'error:VALIDATION:platform_options_not_object', 'update_post_with_variants: platform options must be an object');
select is(
  tests.run_as_msg('a_editor', $$select public.update_post_with_variants(tests.id('a_post_editor'), jsonb_build_object(
    'variants', jsonb_build_array(jsonb_build_object('social_account_id', tests.id('a_account'))),
    'media', jsonb_build_array(jsonb_build_object('media_asset_id', tests.id('a_media_editor'),
                                                  'variant_social_account_id', tests.id('a_account2')))))$$),
  'error:VALIDATION:media_variant_unknown', 'update_post_with_variants: media can only be attached to a selected account');
select is(
  tests.run_as_msg('a_editor', $$select public.update_post_with_variants(tests.id('a_post_editor'), jsonb_build_object(
    'variants', jsonb_build_array(jsonb_build_object('social_account_id', tests.id('a_account'))),
    'media', jsonb_build_array(
      jsonb_build_object('media_asset_id', tests.id('a_media_editor'), 'position', 0),
      jsonb_build_object('media_asset_id', tests.id('a_media_contributor'), 'position', 0))))$$),
  'error:VALIDATION:media_position_duplicate', 'update_post_with_variants: two files cannot share a position');
select is(
  tests.run_as_msg('a_editor', $$select public.update_post_with_variants(tests.id('a_post_editor'), jsonb_build_object(
    'variants', jsonb_build_array(jsonb_build_object('social_account_id', tests.id('a_account'))),
    'media', jsonb_build_array(jsonb_build_object('media_asset_id', tests.id('a_media_editor'), 'position', -1))))$$),
  'error:VALIDATION:media_position_invalid', 'update_post_with_variants: a position must be a small whole number');

-- A new variant needs a usable account; a variant that already exists may stay.
update public.social_accounts set status = 'disconnected' where id = tests.id('a_account2');
select is(
  tests.run_as_msg('a_editor', $$select public.update_post_with_variants(tests.id('a_post_editor'), jsonb_build_object(
    'variants', jsonb_build_array(
      jsonb_build_object('social_account_id', tests.id('a_account')),
      jsonb_build_object('social_account_id', tests.id('a_account2')))))$$),
  'error:VALIDATION:variant_account_unknown', 'update_post_with_variants: a disconnected account cannot be added');
select is(
  tests.run_as('a_editor', $$select public.update_post_with_variants(tests.id('a_post_contributor'), jsonb_build_object(
    'content', 'Still editable',
    'variants', jsonb_build_array(jsonb_build_object('social_account_id', tests.id('a_account2')))))$$),
  'rows:1', 'update_post_with_variants: a variant of an account that was disconnected later can still be saved');
update public.social_accounts set status = 'active' where id = tests.id('a_account2');

-- A file that was removed from the library: stays on the post, cannot be newly attached.
update public.media_assets set deleted_at = now() where id = tests.id('a_media_editor');
select is(
  tests.run_as('a_editor', $$select public.update_post_with_variants(tests.id('a_post_editor'), jsonb_build_object(
    'content', 'Keeps its file',
    'variants', jsonb_build_array(jsonb_build_object('social_account_id', tests.id('a_account'))),
    'media', jsonb_build_array(jsonb_build_object('media_asset_id', tests.id('a_media_editor')))))$$),
  'rows:1', 'update_post_with_variants: a file that is already attached stays valid after it left the library');
select is(
  tests.run_as_msg('a_editor', $$select public.update_post_with_variants(tests.id('a_post_contributor'), jsonb_build_object(
    'variants', jsonb_build_array(jsonb_build_object('social_account_id', tests.id('a_account2'))),
    'media', jsonb_build_array(jsonb_build_object('media_asset_id', tests.id('a_media_editor')))))$$),
  'error:VALIDATION:media_asset_unknown', 'update_post_with_variants: a deleted file cannot be attached to another post');
update public.media_assets set deleted_at = null where id = tests.id('a_media_editor');

-- ===========================================================================
-- update_post_with_variants: status rules
-- ===========================================================================
-- Scheduled: text may change, accounts may not.
select is(
  tests.exec_as('a_editor', $$select public.update_post_with_variants(tests.id('a_post_scheduled'), jsonb_build_object(
    'title', 'Scheduled', 'content', 'Edited while scheduled',
    'variants', jsonb_build_array(jsonb_build_object('social_account_id', tests.id('a_account'), 'content', 'FB'))))$$),
  'rows:1', 'update_post_with_variants: a publisher edits the text of a scheduled post');
select is(
  (select row(p.status, p.content, pv.status, pv.content, pv.id)::text
   from public.posts p join public.post_variants pv on pv.post_id = p.id where p.id = tests.id('a_post_scheduled')),
  row('scheduled', 'Edited while scheduled', 'scheduled', 'FB', tests.id('a_variant_scheduled'))::text,
  'update_post_with_variants: the post stays scheduled and its variant keeps its id and status');
select is((select count(*) from public.scheduled_posts where post_id = tests.id('a_post_scheduled')), 1::bigint,
  'update_post_with_variants: the publish job is untouched');
select is(
  tests.run_as_msg('a_editor', $$select public.update_post_with_variants(tests.id('a_post_scheduled'), jsonb_build_object(
    'variants', jsonb_build_array(
      jsonb_build_object('social_account_id', tests.id('a_account')),
      jsonb_build_object('social_account_id', tests.id('a_account2')))))$$),
  'error:CONFLICT:scheduled_accounts_locked', 'update_post_with_variants: an account cannot be added to a scheduled post');
select is(
  tests.run_as_msg('a_editor', $$select public.update_post_with_variants(tests.id('a_post_scheduled'), '{"variants": []}'::jsonb)$$),
  'error:CONFLICT:scheduled_accounts_locked', 'update_post_with_variants: an account cannot be removed from a scheduled post');
select is((select count(*) from public.scheduled_posts where post_id = tests.id('a_post_scheduled')), 1::bigint,
  'update_post_with_variants: a refused change leaves the publish job in place');

-- Contributors: own posts while draft or pending approval.
update public.posts set status = 'pending_approval' where id = tests.id('a_post_contributor');
select is(tests.run_as('a_contributor', $$select public.update_post_with_variants(tests.id('a_post_contributor'), '{"content": "x"}'::jsonb)$$),
  'rows:1', 'update_post_with_variants: a contributor edits the own post while it waits for approval');
select is(
  tests.run_as_msg('a_contributor', $$select public.update_post_with_variants(tests.id('a_post_contributor'), '{"content": "x"}'::jsonb)$$),
  'error:FORBIDDEN:post_locked_for_role', format('update_post_with_variants: a contributor cannot edit the own post once it is %s', s))
from unnest(array['approved', 'scheduled', 'published']) s
where tests.exec_as('service_role', format($$update public.posts set status = %L where id = tests.id('a_post_contributor')$$, s)) = 'rows:1';

select is(
  tests.run_as_msg('a_owner', $$select public.update_post_with_variants(tests.id('a_post_contributor'), '{"content": "x"}'::jsonb)$$),
  'error:CONFLICT:post_not_editable', format('update_post_with_variants: nobody edits a %s post', s))
from unnest(array['publishing', 'published', 'partially_published', 'failed', 'cancelled']) s
where tests.exec_as('service_role', format($$update public.posts set status = %L where id = tests.id('a_post_contributor')$$, s)) = 'rows:1';
update public.posts set status = 'approved' where id = tests.id('a_post_contributor');
select is(tests.run_as('a_admin', $$select public.update_post_with_variants(tests.id('a_post_contributor'), '{"content": "x"}'::jsonb)$$),
  'rows:1', 'update_post_with_variants: a publisher edits an approved post');
update public.posts set status = 'draft', deleted_at = now() where id = tests.id('a_post_contributor');
select is(tests.run_as_msg('a_owner', $$select public.update_post_with_variants(tests.id('a_post_contributor'), '{"content": "x"}'::jsonb)$$),
  'error:NOT_FOUND:post_not_found', 'update_post_with_variants: a deleted post is NOT_FOUND');
update public.posts set deleted_at = null where id = tests.id('a_post_contributor');

-- ===========================================================================
-- reject_post
-- ===========================================================================
select is(tests.run_as('anon', $$select public.reject_post(tests.id('a_post_contributor'), 'x')$$), 'error:42501',
  'reject_post: anon cannot call it');
select is(tests.run_as_msg('a_editor', $$select public.reject_post(tests.id('a_post_contributor'), 'Not yet')$$),
  'error:CONFLICT:post_not_pending_approval', 'reject_post: a draft cannot be rejected');

select is(tests.exec_as('a_contributor', $$update public.posts set status = 'pending_approval' where id = tests.id('a_post_contributor')$$),
  'rows:1', 'posts: the author submits the draft');

select is(tests.run_as_msg(u, $$select public.reject_post(tests.id('a_post_contributor'), 'Not yet')$$),
  'error:NOT_FOUND:post_not_found', format('reject_post: %s gets NOT_FOUND', u))
from unnest(array['outsider', 'b_owner', 'b_editor']) u;
select is(tests.run_as_msg(u, $$select public.reject_post(tests.id('a_post_contributor'), 'Not yet')$$),
  'error:FORBIDDEN:role_not_allowed', format('reject_post: %s is not a publisher', u))
from unnest(array['a_contributor', 'a_viewer']) u;
select is(tests.run_as(u, $$select public.reject_post(tests.id('a_post_contributor'), 'Not yet')$$),
  'rows:1', format('reject_post: %s may reject', u))
from unnest(array['a_owner', 'a_admin', 'a_editor']) u;
select is(tests.run_as_msg('a_editor', format($$select public.reject_post(tests.id('a_post_contributor'), %L)$$, r)),
  'error:VALIDATION:reason_required', 'reject_post: a reason is required')
from unnest(array['', '   ']) r;
select is(tests.run_as_msg('a_editor', $$select public.reject_post(tests.id('a_post_contributor'), null)$$),
  'error:VALIDATION:reason_required', 'reject_post: a null reason is refused');
select is(tests.run_as_msg('a_editor', $$select public.reject_post(tests.id('a_post_contributor'), repeat('x', 501))$$),
  'error:VALIDATION:reason_too_long', 'reject_post: the reason is limited to 500 characters');
select is(tests.run_as_msg('a_editor', $$select public.reject_post(gen_random_uuid(), 'x')$$),
  'error:NOT_FOUND:post_not_found', 'reject_post: an unknown post is NOT_FOUND');
select is((select row(status, rejection_reason)::text from public.posts where id = tests.id('a_post_contributor')),
  row('pending_approval', null::text)::text, 'reject_post: refused calls change nothing');

select is(tests.exec_as('a_editor', $$select public.reject_post(tests.id('a_post_contributor'), '  Shorten the first paragraph.  ')$$),
  'rows:1', 'reject_post: an editor sends the post back');
select is(
  (select row(status, rejection_reason, rejected_by, rejected_at is not null, approved_by)::text from public.posts where id = tests.id('a_post_contributor')),
  row('draft', 'Shorten the first paragraph.', tests.id('a_editor'), true, null::uuid)::text,
  'reject_post: the post is a draft again and carries the trimmed reason, who rejected it and when');
select is(tests.run_as_msg('a_editor', $$select public.reject_post(tests.id('a_post_contributor'), 'Again')$$),
  'error:CONFLICT:post_not_pending_approval', 'reject_post: a post cannot be rejected twice');
select is(tests.run_as(u, $$select 1 from public.posts where id = tests.id('a_post_contributor') and rejection_reason is not null$$),
  'rows:1', format('posts: %s can read the reason', u))
from unnest(array['a_contributor', 'a_editor']) u;
select is(tests.run_as('b_owner', $$select 1 from public.posts where rejection_reason is not null$$), 'rows:0',
  'posts: another workspace cannot read the reason');
select is(tests.run_as('a_editor', format($$update public.posts set %s where id = tests.id('a_post_contributor')$$, c)),
  'error:42501', format('posts: a user session cannot write %s', c))
from unnest(array[$$rejection_reason = 'forged'$$, $$rejected_by = tests.id('a_owner')$$, $$rejected_at = now()$$,
                  $$rejection_reason = null$$]) c;

-- Editing keeps the reason; submitting again clears it.
select is(tests.exec_as('a_contributor', $$select public.update_post_with_variants(tests.id('a_post_contributor'), '{"content": "Shorter"}'::jsonb)$$),
  'rows:1', 'posts: the author edits the rejected draft');
select is((select rejection_reason from public.posts where id = tests.id('a_post_contributor')), 'Shorten the first paragraph.',
  'posts: editing a rejected draft keeps the reason');
select is(tests.exec_as('a_contributor', $$update public.posts set status = 'pending_approval' where id = tests.id('a_post_contributor')$$),
  'rows:1', 'posts: the author submits again');
select is(
  (select row(status, rejection_reason, rejected_by, rejected_at)::text from public.posts where id = tests.id('a_post_contributor')),
  row('pending_approval', null::text, null::uuid, null::timestamptz)::text,
  'posts: submitting again clears the rejection');

-- Withdrawing (pending -> draft without reject_post) records no rejection.
select is(tests.exec_as('a_contributor', $$update public.posts set status = 'draft' where id = tests.id('a_post_contributor')$$),
  'rows:1', 'posts: the author withdraws the post');
select is((select rejection_reason from public.posts where id = tests.id('a_post_contributor')), null,
  'posts: withdrawing is not a rejection');

-- A rejected draft that is submitted and approved again, or scheduled, loses the reason too.
update public.posts set status = 'pending_approval' where id = tests.id('a_post_contributor');
select is(tests.exec_as('a_owner', $$select public.reject_post(tests.id('a_post_contributor'), 'Second round')$$), 'rows:1',
  'reject_post: the owner rejects');
select is((select rejected_by from public.posts where id = tests.id('a_post_contributor')), tests.id('a_owner'),
  'reject_post: records the owner');
select is(tests.run_as_msg('a_editor', $$update public.posts set status = 'approved' where id = tests.id('a_post_contributor')$$),
  'error:FORBIDDEN:post_status_transition', 'posts: a publisher cannot approve a draft with a table update');
update public.posts set status = 'pending_approval' where id = tests.id('a_post_contributor');
select is(tests.exec_as('a_editor', $$select public.approve_post(tests.id('a_post_contributor'))$$),
  'rows:1', 'posts: a publisher approves the post submitted again');
select is(
  (select row(status, rejection_reason, rejected_by, rejected_at, approved_by)::text from public.posts where id = tests.id('a_post_contributor')),
  row('approved', null::text, null::uuid, null::timestamptz, tests.id('a_editor'))::text,
  'posts: approving clears the rejection and records the approver');

update public.posts set status = 'pending_approval' where id = tests.id('a_post_editor');
select is(tests.exec_as('a_admin', $$select public.reject_post(tests.id('a_post_editor'), 'Wrong image')$$), 'rows:1',
  'reject_post: an admin rejects the editor''s post');
select is(tests.exec_as('a_editor', $$select public.schedule_post(tests.id('a_post_editor'), now() + interval '1 day', 'UTC')$$), 'rows:1',
  'posts: the rejected draft is scheduled');
select is(
  (select row(status, rejection_reason, rejected_by)::text from public.posts where id = tests.id('a_post_editor')),
  row('scheduled', null::text, null::uuid)::text, 'posts: scheduling (a database function) clears the rejection as well');

-- A profile that is deleted leaves the reason and clears the name.
update public.posts set status = 'pending_approval' where id = tests.id('b_post_contributor');
select is(tests.exec_as('b_editor', $$select public.reject_post(tests.id('b_post_contributor'), 'Typos')$$), 'rows:1',
  'reject_post: works in workspace B');
select is((select count(*) from public.posts where workspace_id = tests.id('ws_a') and rejection_reason is not null), 0::bigint,
  'reject_post: workspace A is not affected by B''s rejection');
delete from auth.users where id = tests.id('b_editor');
select is(
  (select row(rejection_reason, rejected_by)::text from public.posts where id = tests.id('b_post_contributor')),
  row('Typos', null::uuid)::text, 'posts: deleting the rejecting user keeps the reason (rejected_by is set null)');

select * from finish();
rollback;
