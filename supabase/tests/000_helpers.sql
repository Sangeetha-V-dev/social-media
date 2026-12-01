-- Shared pgTAP helpers. This file sorts first, so it runs before every other
-- test file. It is the only file that commits: it (re)creates the `tests`
-- schema in the LOCAL database. Every other file runs inside
-- begin ... rollback and builds its own data with tests.create_fixtures().
--
--   tests.create_fixtures()            two workspaces (a, b), one user per role in each,
--                                      one row in every table for each workspace
--   tests.id('a_post_contrib')         id of a fixture row
--   tests.authenticate_as('a_editor')  act as that user until tests.clear_authentication()
--   tests.run_as(user, sql)            run sql as that user, ALWAYS rolled back:
--                                      'rows:<n>' or 'error:<sqlstate>'
--   tests.run_as_msg(user, sql)        same, but errors read 'error:<message>[:<detail>]'
--   tests.exec_as(user, sql)           run sql as that user and KEEP the effect
--   user may also be 'anon' or 'service_role'.

create schema if not exists tests;
grant usage on schema tests to anon, authenticated, service_role;

create table if not exists tests.fixtures (
  key text primary key,
  id  uuid not null
);
-- Writable by the test roles so tests.remember() also works while acting as a user.
grant select, insert, update, delete on tests.fixtures to anon, authenticated, service_role;

-- Every table in public must be listed here; 001_schema_security fails otherwise.
--   kind:       tenant (workspace data), server (no browser access), global
--   ws_col:     the column that holds the workspace id
--   upd_col:    a column `authenticated` is allowed to update (null = none)
--   can_delete: `authenticated` holds the DELETE privilege
create table if not exists tests.table_registry (
  table_name text primary key,
  kind       text not null check (kind in ('tenant', 'server', 'global')),
  ws_col     text,
  upd_col    text,
  can_delete boolean not null default false
);
grant select on tests.table_registry to anon, authenticated, service_role;

truncate tests.table_registry;
insert into tests.table_registry (table_name, kind, ws_col, upd_col, can_delete) values
  ('profiles',                   'global', null,           null,           false),
  ('subscription_plans',         'global', null,           null,           false),
  ('workspaces',                 'tenant', 'id',           'name',         false),
  ('workspace_members',          'tenant', 'workspace_id', null,           true),
  ('workspace_invitations',      'tenant', 'workspace_id', 'status',       true),
  ('social_accounts',            'tenant', 'workspace_id', 'display_name', false),
  ('media_assets',               'tenant', 'workspace_id', 'alt_text',     true),
  ('posts',                      'tenant', 'workspace_id', 'title',        true),
  ('post_variants',              'tenant', 'workspace_id', 'content',      true),
  ('post_media',                 'tenant', 'workspace_id', 'alt_text',     true),
  ('scheduled_posts',            'tenant', 'workspace_id', null,           false),
  ('publishing_attempts',        'tenant', 'workspace_id', null,           false),
  ('comments',                   'tenant', 'workspace_id', 'status',       false),
  ('conversations',              'tenant', 'workspace_id', 'status',       false),
  ('messages',                   'tenant', 'workspace_id', null,           false),
  ('automation_workflows',       'tenant', 'workspace_id', 'name',         true),
  ('automation_runs',            'tenant', 'workspace_id', null,           false),
  ('ai_generations',             'tenant', 'workspace_id', null,           false),
  ('ai_reply_suggestions',       'tenant', 'workspace_id', 'final_text',   false),
  ('analytics_snapshots',        'tenant', 'workspace_id', null,           false),
  ('prediction_models',          'tenant', 'workspace_id', null,           false),
  ('prediction_results',         'tenant', 'workspace_id', null,           false),
  ('notifications',              'tenant', 'workspace_id', 'read_at',      true),
  ('activity_logs',              'tenant', 'workspace_id', null,           false),
  ('usage_counters',             'tenant', 'workspace_id', null,           false),
  ('social_account_credentials', 'server', 'workspace_id', null,           false),
  ('oauth_states',               'server', 'workspace_id', null,           false),
  ('webhook_events',             'server', 'workspace_id', null,           false),
  ('rate_limit_counters',        'server', null,           null,           false);

-- ---------------------------------------------------------------------------
-- Fixture ids
-- ---------------------------------------------------------------------------
create or replace function tests.remember(p_key text, p_id uuid)
returns uuid
language plpgsql
as $$
begin
  insert into tests.fixtures (key, id) values (p_key, p_id)
  on conflict (key) do update set id = excluded.id;
  return p_id;
end;
$$;

create or replace function tests.id(p_key text)
returns uuid
language plpgsql
stable
as $$
declare
  v_id uuid;
begin
  select f.id into v_id from tests.fixtures f where f.key = p_key;
  if v_id is null then
    raise exception 'unknown test fixture: %', p_key;
  end if;
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Acting as a user
-- ---------------------------------------------------------------------------
create or replace function tests.authenticate_as(p_key text)
returns void
language plpgsql
as $$
begin
  if p_key = 'anon' then
    perform set_config('request.jwt.claims', '{"role": "anon"}', true);
    perform set_config('role', 'anon', true);
  elsif p_key = 'service_role' then
    perform set_config('request.jwt.claims', '{"role": "service_role"}', true);
    perform set_config('role', 'service_role', true);
  else
    perform set_config(
      'request.jwt.claims',
      json_build_object(
        'sub', tests.id(p_key),
        'role', 'authenticated',
        'email', p_key || '@test.local'
      )::text,
      true
    );
    perform set_config('role', 'authenticated', true);
  end if;
end;
$$;

create or replace function tests.clear_authentication()
returns void
language plpgsql
as $$
begin
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '', true);
end;
$$;

create or replace function tests._run(p_key text, p_sql text, p_keep boolean, p_verbose boolean)
returns text
language plpgsql
as $$
declare
  v_rows   bigint;
  v_result text;
  v_detail text;
begin
  begin
    perform tests.authenticate_as(p_key);
    execute p_sql;
    get diagnostics v_rows = row_count;
    if not p_keep then
      -- Undo the statement (and the role switch) by leaving through the handler.
      raise exception using errcode = 'TR0LL', message = v_rows::text;
    end if;
    v_result := 'rows:' || v_rows::text;
  exception
    when sqlstate 'TR0LL' then
      v_result := 'rows:' || sqlerrm;
    when others then
      get stacked diagnostics v_detail = pg_exception_detail;
      if p_verbose then
        v_result := 'error:' || sqlerrm || case when coalesce(v_detail, '') <> '' then ':' || v_detail else '' end;
      else
        v_result := 'error:' || sqlstate;
      end if;
  end;
  perform tests.clear_authentication();
  return v_result;
end;
$$;

create or replace function tests.run_as(p_key text, p_sql text)
returns text language sql as $$ select tests._run(p_key, p_sql, false, false); $$;

create or replace function tests.run_as_msg(p_key text, p_sql text)
returns text language sql as $$ select tests._run(p_key, p_sql, false, true); $$;

create or replace function tests.exec_as(p_key text, p_sql text)
returns text language sql as $$ select tests._run(p_key, p_sql, true, true); $$;

-- A copy of one workspace-A row of the table as jsonb, with a fresh primary
-- key, for "insert a row into somebody else's workspace" checks.
create or replace function tests.row_copy(p_table text, p_ws_col text, p_workspace_id uuid)
returns jsonb
language plpgsql
as $$
declare
  v_row jsonb;
begin
  execute format('select to_jsonb(t) from public.%I t where t.%I = $1 limit 1', p_table, p_ws_col)
    into v_row using p_workspace_id;
  if v_row is null then
    raise exception 'no fixture row in % for workspace %', p_table, p_workspace_id;
  end if;
  if p_ws_col <> 'id' and v_row ? 'id' then
    v_row := v_row || jsonb_build_object('id', gen_random_uuid());
  end if;
  return v_row;
end;
$$;

-- ---------------------------------------------------------------------------
-- Fixtures
-- ---------------------------------------------------------------------------
create or replace function tests.create_user(p_key text, p_confirmed boolean default true)
returns uuid
language plpgsql
as $$
declare
  v_id uuid := gen_random_uuid();
begin
  insert into auth.users (
    instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at
  )
  values (
    '00000000-0000-0000-0000-000000000000', v_id, 'authenticated', 'authenticated',
    p_key || '@test.local', 'not-a-real-hash',
    case when p_confirmed then now() else null end,
    '{"provider": "email", "providers": ["email"]}'::jsonb,
    jsonb_build_object('full_name', initcap(replace(p_key, '_', ' '))),
    now(), now()
  );
  return tests.remember(p_key, v_id);
end;
$$;

create or replace function tests.create_fixtures()
returns void
language plpgsql
as $$
declare
  v_prefix   text;
  v_role     text;
  v_ws       uuid;
  v_plan     uuid;
  v_user     uuid;
  v_account  uuid;
  v_post     uuid;
  v_variant  uuid;
  v_media    uuid;
  v_job      uuid;
  v_conv     uuid;
  v_comment  uuid;
  v_workflow uuid;
  v_run      uuid;
  v_gen      uuid;
  v_model    uuid;
  v_id       uuid;
begin
  delete from tests.fixtures;
  select sp.id into v_plan from public.subscription_plans sp where sp.code = 'free';
  -- The fixture workspaces have five members, one pending invitation and one
  -- active workflow each. Room is made in the plan (inside the test's own
  -- transaction) so the seat and automation limits do not refuse ordinary
  -- writes; the tests of those limits set the numbers themselves.
  update public.subscription_plans
  set limits = limits || '{"max_members": 25, "max_automations": 5}'::jsonb
  where code = 'free';

  perform tests.create_user('outsider');
  perform tests.create_user('unverified', false);

  foreach v_prefix in array array['a', 'b'] loop
    foreach v_role in array array['owner', 'admin', 'editor', 'contributor', 'viewer'] loop
      perform tests.create_user(v_prefix || '_' || v_role);
    end loop;

    insert into public.workspaces (name, slug, timezone, owner_id, plan_id)
    values ('Test ' || upper(v_prefix), 'test-ws-' || v_prefix, 'UTC', tests.id(v_prefix || '_owner'), v_plan)
    returning id into v_ws;
    perform tests.remember('ws_' || v_prefix, v_ws);

    foreach v_role in array array['owner', 'admin', 'editor', 'contributor', 'viewer'] loop
      insert into public.workspace_members (workspace_id, user_id, role)
      values (v_ws, tests.id(v_prefix || '_' || v_role), v_role)
      returning id into v_id;
      perform tests.remember(v_prefix || '_member_' || v_role, v_id);
    end loop;

    insert into public.workspace_invitations (workspace_id, email, role, token_hash, invited_by)
    values (v_ws, 'invitee-' || v_prefix || '@test.local', 'editor',
            encode(sha256(convert_to('token-' || v_prefix, 'UTF8')), 'hex'), tests.id(v_prefix || '_owner'))
    returning id into v_id;
    perform tests.remember(v_prefix || '_invitation', v_id);

    insert into public.activity_logs (workspace_id, actor_id, actor_type, action, entity_type)
    values (v_ws, tests.id(v_prefix || '_owner'), 'user', 'workspace.created', 'workspace')
    returning id into v_id;
    perform tests.remember(v_prefix || '_log', v_id);

    foreach v_role in array array['owner', 'viewer'] loop
      insert into public.notifications (workspace_id, user_id, type, title)
      values (v_ws, tests.id(v_prefix || '_' || v_role), 'post_failed', 'Fixture notification')
      returning id into v_id;
      perform tests.remember(v_prefix || '_notification_' || v_role, v_id);
    end loop;

    insert into public.usage_counters (workspace_id, period_start, metric, value)
    values (v_ws, date '2026-01-01', 'ai_credits', 5);

    -- Social account + server-only companions
    insert into public.social_accounts (workspace_id, platform, account_type, external_account_id, display_name, connected_by)
    values (v_ws, 'facebook', 'page', 'ext-' || v_prefix, 'Fixture Page ' || v_prefix, tests.id(v_prefix || '_owner'))
    returning id into v_account;
    perform tests.remember(v_prefix || '_account', v_account);

    insert into public.social_accounts (workspace_id, platform, account_type, external_account_id, display_name)
    values (v_ws, 'linkedin', 'organization', 'ext2-' || v_prefix, 'Fixture Org ' || v_prefix)
    returning id into v_id;
    perform tests.remember(v_prefix || '_account2', v_id);

    insert into public.social_account_credentials (social_account_id, workspace_id, access_token_ciphertext, key_version)
    values (v_account, v_ws, 'v1.aXY.dGFn.Y2lwaGVy', 1);

    insert into public.oauth_states (state_hash, workspace_id, user_id, platform)
    values ('state-' || v_prefix, v_ws, tests.id(v_prefix || '_owner'), 'facebook')
    returning id into v_id;
    perform tests.remember(v_prefix || '_oauth_state', v_id);

    insert into public.webhook_events (platform, dedupe_key, workspace_id, social_account_id, payload)
    values ('facebook', 'event-' || v_prefix, v_ws, v_account, '{}'::jsonb)
    returning id into v_id;
    perform tests.remember(v_prefix || '_webhook_event', v_id);

    -- Media: one by the contributor, one by the editor
    foreach v_role in array array['contributor', 'editor'] loop
      v_media := gen_random_uuid();
      insert into public.media_assets (id, workspace_id, uploaded_by, storage_path, file_name, mime_type, kind, size_bytes, status)
      values (v_media, v_ws, tests.id(v_prefix || '_' || v_role),
              v_ws::text || '/' || v_media::text || '/photo.png', 'photo.png', 'image/png', 'image', 1024, 'ready');
      perform tests.remember(v_prefix || '_media_' || v_role, v_media);
    end loop;

    -- Posts: drafts by the contributor and by the editor, each with a variant
    foreach v_role in array array['contributor', 'editor'] loop
      insert into public.posts (workspace_id, author_id, title, content)
      values (v_ws, tests.id(v_prefix || '_' || v_role), 'Draft by ' || v_role, 'Fixture content')
      returning id into v_post;
      perform tests.remember(v_prefix || '_post_' || v_role, v_post);

      insert into public.post_variants (workspace_id, post_id, social_account_id, platform)
      values (v_ws, v_post, v_account, '')
      returning id into v_variant;
      perform tests.remember(v_prefix || '_variant_' || v_role, v_variant);

      insert into public.post_media (workspace_id, post_id, media_asset_id, position)
      values (v_ws, v_post, tests.id(v_prefix || '_media_' || v_role), 0)
      returning id into v_id;
      perform tests.remember(v_prefix || '_post_media_' || v_role, v_id);
    end loop;

    -- A scheduled post with its job and one finished attempt
    insert into public.posts (workspace_id, author_id, title, content, status, scheduled_at, timezone)
    values (v_ws, tests.id(v_prefix || '_editor'), 'Scheduled', 'Fixture scheduled', 'scheduled',
            now() + interval '1 day', 'UTC')
    returning id into v_post;
    perform tests.remember(v_prefix || '_post_scheduled', v_post);

    insert into public.post_variants (workspace_id, post_id, social_account_id, platform, status)
    values (v_ws, v_post, v_account, '', 'scheduled')
    returning id into v_variant;
    perform tests.remember(v_prefix || '_variant_scheduled', v_variant);

    insert into public.scheduled_posts (workspace_id, post_id, post_variant_id, social_account_id, scheduled_at, timezone, next_attempt_at)
    values (v_ws, v_post, v_variant, v_account, now() + interval '1 day', 'UTC', now() + interval '1 day')
    returning id into v_job;
    perform tests.remember(v_prefix || '_job', v_job);

    insert into public.publishing_attempts (workspace_id, scheduled_post_id, post_variant_id, social_account_id, attempt_number, trigger)
    values (v_ws, v_job, v_variant, v_account, 1, 'cron')
    returning id into v_id;
    perform tests.remember(v_prefix || '_attempt', v_id);

    -- Engagement
    insert into public.comments (workspace_id, social_account_id, platform, external_comment_id, external_post_id,
                                 direction, body, platform_created_at)
    values (v_ws, v_account, 'facebook', 'c-1', 'p-1', 'inbound', 'Nice post', now())
    returning id into v_comment;
    perform tests.remember(v_prefix || '_comment', v_comment);

    insert into public.conversations (workspace_id, social_account_id, platform, external_conversation_id)
    values (v_ws, v_account, 'facebook', 't-1')
    returning id into v_conv;
    perform tests.remember(v_prefix || '_conversation', v_conv);

    insert into public.messages (workspace_id, conversation_id, external_message_id, direction, sender_type, body, status)
    values (v_ws, v_conv, 'm-1', 'inbound', 'contact', 'Hello', 'received')
    returning id into v_id;
    perform tests.remember(v_prefix || '_message', v_id);

    -- AI + automations
    insert into public.ai_generations (workspace_id, user_id, kind, provider, model, prompt_version, input, status)
    values (v_ws, tests.id(v_prefix || '_editor'), 'reply', 'fake', 'fake-1', 'v1', '{}'::jsonb, 'succeeded')
    returning id into v_gen;
    perform tests.remember(v_prefix || '_generation', v_gen);

    insert into public.automation_workflows (workspace_id, name, trigger_type, created_by, status)
    values (v_ws, 'Fixture workflow', 'comment_received', tests.id(v_prefix || '_admin'), 'active')
    returning id into v_workflow;
    perform tests.remember(v_prefix || '_workflow', v_workflow);

    insert into public.automation_runs (workspace_id, workflow_id, dedupe_key, trigger_event)
    values (v_ws, v_workflow, 'comment:' || v_comment::text, '{}'::jsonb)
    returning id into v_run;
    perform tests.remember(v_prefix || '_run', v_run);

    insert into public.ai_reply_suggestions (workspace_id, target_type, comment_id, ai_generation_id, automation_run_id, suggested_text)
    values (v_ws, 'comment', v_comment, v_gen, v_run, 'Thank you!')
    returning id into v_id;
    perform tests.remember(v_prefix || '_suggestion', v_id);

    -- Analytics + predictions
    insert into public.analytics_snapshots (workspace_id, social_account_id, scope, platform, snapshot_date, impressions, followers)
    values (v_ws, v_account, 'account', 'facebook', date '2026-11-01', 100, 1000)
    returning id into v_id;
    perform tests.remember(v_prefix || '_snapshot', v_id);

    insert into public.prediction_models (workspace_id, social_account_id, model_type, version, status, trained_at,
                                          training_sample_size, parameters, evaluation)
    values (v_ws, v_account, 'baseline_bucket', 1, 'active', now(), 40, '{}'::jsonb, '{}'::jsonb)
    returning id into v_model;
    perform tests.remember(v_prefix || '_model', v_model);

    insert into public.prediction_results (workspace_id, post_id, post_variant_id, social_account_id, model_id,
                                           features, intervals, sample_size, confidence_label)
    values (v_ws, v_post, v_variant, v_account, v_model, '{}'::jsonb, '{}'::jsonb, 40, 'low')
    returning id into v_id;
    perform tests.remember(v_prefix || '_prediction', v_id);
  end loop;
end;
$$;

grant execute on all functions in schema tests to anon, authenticated, service_role;

-- pg_prove needs a plan in every file.
begin;
select plan(1);
select has_schema('tests', 'tests schema is installed');
select * from finish();
rollback;
