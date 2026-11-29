-- 01 extensions_and_private_schema
-- Private schema for helpers and server-only objects, scheduling extensions,
-- and the shared updated_at trigger function.

-- ---------------------------------------------------------------------------
-- Private schema: never listed in the Data API "exposed schemas".
-- ---------------------------------------------------------------------------
create schema if not exists private;

revoke all on schema private from public, anon, authenticated;
-- Policies, check constraints and triggers call helpers in this schema, so the
-- role needs USAGE. EXECUTE is granted function by function.
grant usage on schema private to authenticated;

-- ---------------------------------------------------------------------------
-- Extensions
-- ---------------------------------------------------------------------------
create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

-- ---------------------------------------------------------------------------
-- Shared updated_at trigger
-- ---------------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

revoke execute on function public.set_updated_at() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Small pure helpers
-- ---------------------------------------------------------------------------

-- Text to uuid without raising on malformed input (used by storage and
-- realtime policies, where the value comes from a client-chosen path or topic).
create or replace function private.try_uuid(p_value text)
returns uuid
language sql
immutable
set search_path = ''
as $$
  select case
    when p_value ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
      then p_value::uuid
    else null
  end;
$$;

revoke execute on function private.try_uuid(text) from public, anon;
grant execute on function private.try_uuid(text) to authenticated, service_role;

-- True when the name is a time zone PostgreSQL knows (IANA names).
create or replace function private.is_valid_timezone(p_timezone text)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1 from pg_catalog.pg_timezone_names tz where tz.name = p_timezone
  );
$$;

revoke execute on function private.is_valid_timezone(text) from public, anon, authenticated;

-- True when the request carries a service_role JWT (secret key).
create or replace function private.is_service_role()
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role',
    ''
  ) = 'service_role';
$$;

revoke execute on function private.is_service_role() from public, anon, authenticated;
