-- 15 analytics_and_predictions
-- analytics_snapshots, prediction_models, prediction_results and the
-- read-only aggregation RPCs (security invoker, so RLS applies).

-- ---------------------------------------------------------------------------
-- analytics_snapshots: one row per account (or post variant) per UTC day.
-- A null metric means "not available", never zero.
-- ---------------------------------------------------------------------------
create table public.analytics_snapshots (
  id                uuid primary key default gen_random_uuid(),
  workspace_id      uuid not null references public.workspaces (id) on delete cascade,
  social_account_id uuid not null,
  -- Null for account-level rows.
  post_variant_id   uuid,
  scope             text not null check (scope in ('account', 'post')),
  platform          text not null,
  snapshot_date     date not null,
  captured_at       timestamptz not null default now(),
  impressions       bigint,
  views             bigint,
  reach             bigint,
  likes             bigint,
  comments_count    bigint,
  shares            bigint,
  saves             bigint,
  clicks            bigint,
  followers         bigint,
  -- Computed by the app; the formula is stored in raw_metrics.formula.
  engagement_rate   numeric(8, 5),
  raw_metrics       jsonb not null default '{}'::jsonb,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  constraint analytics_snapshots_scope_target_check check (
    (scope = 'account' and post_variant_id is null)
    or (scope = 'post' and post_variant_id is not null)
  ),
  constraint analytics_snapshots_social_account_fkey
    foreign key (workspace_id, social_account_id) references public.social_accounts (workspace_id, id) on delete cascade,
  constraint analytics_snapshots_post_variant_fkey
    foreign key (workspace_id, post_variant_id) references public.post_variants (workspace_id, id) on delete cascade
);

-- One row per day; later captures on the same day update it (upsert target).
create unique index analytics_snapshots_unique_day_idx
  on public.analytics_snapshots (social_account_id, scope, post_variant_id, snapshot_date) nulls not distinct;
create index analytics_snapshots_workspace_date_idx on public.analytics_snapshots (workspace_id, snapshot_date);
create index analytics_snapshots_variant_date_idx on public.analytics_snapshots (post_variant_id, snapshot_date);

alter table public.analytics_snapshots enable row level security;

create trigger analytics_snapshots_set_updated_at
before update on public.analytics_snapshots
for each row execute function public.set_updated_at();

revoke all on table public.analytics_snapshots from anon, authenticated;
grant select on table public.analytics_snapshots to authenticated;
grant all on table public.analytics_snapshots to service_role;

create policy "analytics_snapshots_select_members"
on public.analytics_snapshots for select to authenticated
using ( workspace_id in (select private.user_workspace_ids()) );

-- ---------------------------------------------------------------------------
-- prediction_models: trained parameters and measured quality.
-- ---------------------------------------------------------------------------
create table public.prediction_models (
  id                   uuid primary key default gen_random_uuid(),
  workspace_id         uuid not null references public.workspaces (id) on delete cascade,
  social_account_id    uuid not null,
  model_type           text not null check (model_type in ('baseline_bucket', 'ridge', 'logistic')),
  version              integer not null check (version > 0),
  status               text not null check (status in ('active', 'retired', 'insufficient_data')),
  trained_at           timestamptz not null,
  training_sample_size integer not null check (training_sample_size >= 0),
  training_range       daterange,
  parameters           jsonb not null,
  -- Measured on held-out data: mae, mape, baseline_mae, interval_coverage, brier, test_size.
  evaluation           jsonb not null,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  constraint prediction_models_account_type_version_key unique (social_account_id, model_type, version),
  constraint prediction_models_social_account_fkey
    foreign key (workspace_id, social_account_id) references public.social_accounts (workspace_id, id) on delete cascade
);

-- One active model per account and model type.
create unique index prediction_models_one_active_idx
  on public.prediction_models (social_account_id, model_type) where status = 'active';
create index prediction_models_workspace_id_idx on public.prediction_models (workspace_id);

alter table public.prediction_models enable row level security;

create trigger prediction_models_set_updated_at
before update on public.prediction_models
for each row execute function public.set_updated_at();

revoke all on table public.prediction_models from anon, authenticated;
grant select on table public.prediction_models to authenticated;
grant all on table public.prediction_models to service_role;

create policy "prediction_models_select_members"
on public.prediction_models for select to authenticated
using ( workspace_id in (select private.user_workspace_ids()) );

-- ---------------------------------------------------------------------------
-- prediction_results: stored estimates and, later, the real result.
-- ---------------------------------------------------------------------------
create table public.prediction_results (
  id                          uuid primary key default gen_random_uuid(),
  workspace_id                uuid not null references public.workspaces (id) on delete cascade,
  post_id                     uuid,
  post_variant_id             uuid,
  social_account_id           uuid not null,
  -- A model with stored predictions cannot be deleted. "no action" rather than
  -- "restrict" so that hard-deleting a workspace can cascade through both tables.
  model_id                    uuid not null references public.prediction_models (id) on delete no action,
  features                    jsonb not null,
  expected_impressions        bigint,
  expected_likes              bigint,
  expected_comments           bigint,
  expected_engagement_rate    numeric(8, 5),
  high_engagement_probability numeric(4, 3) check (high_engagement_probability between 0 and 1),
  intervals                   jsonb not null,
  sample_size                 integer not null check (sample_size >= 0),
  -- Derived from sample size and measured error, never invented.
  confidence_label            text not null check (confidence_label in ('low', 'medium', 'high')),
  -- Filled 7 days after publishing.
  actual                      jsonb,
  evaluated_at                timestamptz,
  created_at                  timestamptz not null default now(),
  updated_at                  timestamptz not null default now(),
  constraint prediction_results_post_fkey
    foreign key (workspace_id, post_id) references public.posts (workspace_id, id) on delete cascade,
  constraint prediction_results_post_variant_fkey
    foreign key (workspace_id, post_variant_id) references public.post_variants (workspace_id, id) on delete cascade,
  constraint prediction_results_social_account_fkey
    foreign key (workspace_id, social_account_id) references public.social_accounts (workspace_id, id) on delete cascade
);

create index prediction_results_post_variant_id_idx on public.prediction_results (post_variant_id);
create index prediction_results_post_id_idx on public.prediction_results (post_id);
create index prediction_results_social_account_id_idx on public.prediction_results (social_account_id);
create index prediction_results_workspace_created_idx on public.prediction_results (workspace_id, created_at desc);
create index prediction_results_model_evaluated_idx on public.prediction_results (model_id) where actual is not null;
create index prediction_results_model_id_idx on public.prediction_results (model_id);

alter table public.prediction_results enable row level security;

create trigger prediction_results_set_updated_at
before update on public.prediction_results
for each row execute function public.set_updated_at();

revoke all on table public.prediction_results from anon, authenticated;
grant select on table public.prediction_results to authenticated;
grant all on table public.prediction_results to service_role;

create policy "prediction_results_select_members"
on public.prediction_results for select to authenticated
using ( workspace_id in (select private.user_workspace_ids()) );

-- ---------------------------------------------------------------------------
-- dashboard_summary: counts for the stat cards. Security invoker: RLS applies.
-- Returns null when the caller is not a member of the workspace.
-- ---------------------------------------------------------------------------
create or replace function public.dashboard_summary(p_workspace_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select case
    when p_workspace_id in (select private.user_workspace_ids()) then
      jsonb_build_object(
        'posts_draft', (
          select count(*) from public.posts p
          where p.workspace_id = p_workspace_id and p.deleted_at is null and p.status = 'draft'),
        'posts_pending_approval', (
          select count(*) from public.posts p
          where p.workspace_id = p_workspace_id and p.deleted_at is null and p.status = 'pending_approval'),
        'posts_scheduled', (
          select count(*) from public.posts p
          where p.workspace_id = p_workspace_id and p.deleted_at is null and p.status = 'scheduled'),
        'posts_published_30d', (
          select count(*) from public.posts p
          where p.workspace_id = p_workspace_id and p.deleted_at is null
            and p.status in ('published', 'partially_published')
            and p.published_at >= now() - interval '30 days'),
        'posts_failed', (
          select count(*) from public.posts p
          where p.workspace_id = p_workspace_id and p.deleted_at is null
            and p.status in ('failed', 'partially_published')),
        'variants_needing_verification', (
          select count(*) from public.post_variants pv
          where pv.workspace_id = p_workspace_id and pv.status = 'needs_verification'),
        'next_scheduled_at', (
          select min(sp.scheduled_at) from public.scheduled_posts sp
          where sp.workspace_id = p_workspace_id and sp.status in ('pending', 'retry_wait')),
        'accounts_connected', (
          select count(*) from public.social_accounts sa
          where sa.workspace_id = p_workspace_id and sa.status <> 'disconnected'),
        'accounts_needing_attention', (
          select count(*) from public.social_accounts sa
          where sa.workspace_id = p_workspace_id and sa.status in ('needs_reauth', 'expiring_soon', 'error')),
        'comments_new', (
          select count(*) from public.comments c
          where c.workspace_id = p_workspace_id and c.status = 'new' and c.direction = 'inbound'),
        'conversations_open', (
          select count(*) from public.conversations cv
          where cv.workspace_id = p_workspace_id and cv.status in ('open', 'pending')),
        'conversations_unread', (
          select count(*) from public.conversations cv
          where cv.workspace_id = p_workspace_id and cv.unread_count > 0 and cv.status <> 'spam'),
        'ai_replies_pending_approval', (
          select count(*) from public.ai_reply_suggestions s
          where s.workspace_id = p_workspace_id and s.status = 'pending_approval'),
        'notifications_unread', (
          select count(*) from public.notifications n
          where n.workspace_id = p_workspace_id and n.user_id = (select auth.uid()) and n.read_at is null)
      )
    else null
  end;
$$;

-- ---------------------------------------------------------------------------
-- analytics_timeseries: account-level metrics per day, summed over the chosen
-- accounts. A day with no snapshot has no row; a metric no account reported
-- stays null (the UI shows "—", never 0).
-- p_account_ids null or empty = every account of the workspace.
-- ---------------------------------------------------------------------------
create or replace function public.analytics_timeseries(
  p_workspace_id uuid,
  p_from         date,
  p_to           date,
  p_account_ids  uuid[] default null
)
returns table (
  snapshot_date       date,
  accounts_reporting  integer,
  impressions         bigint,
  views               bigint,
  reach               bigint,
  likes               bigint,
  comments_count      bigint,
  shares              bigint,
  saves               bigint,
  clicks              bigint,
  followers           bigint,
  avg_engagement_rate numeric
)
language sql
stable
set search_path = ''
as $$
  select
    s.snapshot_date,
    count(distinct s.social_account_id)::integer,
    sum(s.impressions)::bigint,
    sum(s.views)::bigint,
    sum(s.reach)::bigint,
    sum(s.likes)::bigint,
    sum(s.comments_count)::bigint,
    sum(s.shares)::bigint,
    sum(s.saves)::bigint,
    sum(s.clicks)::bigint,
    sum(s.followers)::bigint,
    round(avg(s.engagement_rate), 5)
  from public.analytics_snapshots s
  where s.workspace_id = p_workspace_id
    and s.workspace_id in (select private.user_workspace_ids())
    and s.scope = 'account'
    and s.snapshot_date between p_from and p_to
    and p_to - p_from <= 731
    and (
      p_account_ids is null
      or cardinality(p_account_ids) = 0
      or s.social_account_id = any (p_account_ids)
    )
  group by s.snapshot_date
  order by s.snapshot_date;
$$;

revoke execute on function public.dashboard_summary(uuid) from public, anon;
revoke execute on function public.analytics_timeseries(uuid, date, date, uuid[]) from public, anon;
grant execute on function public.dashboard_summary(uuid) to authenticated;
grant execute on function public.analytics_timeseries(uuid, date, date, uuid[]) to authenticated;
