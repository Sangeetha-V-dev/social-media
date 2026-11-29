---
name: supabase-database
description: Use when adding or changing a table, column, index, RLS policy, database function, storage policy or cron job in SocialFlow AI, or when writing a Supabase query.
---

# Supabase database changes

Read `docs/DATABASE_SCHEMA.md` first. It is the source of truth for tables and policies.

## Steps for a schema change

1. `npx supabase migration new <purpose>` — one purpose per file. Never edit an applied migration.
2. In the same file: table → indexes → `enable row level security` → policies → grants → triggers.
3. Write the pgTAP test in `supabase/tests/` using the shared helper (two workspaces, one user per role).
4. `npm run db:reset && npm run test:db`
5. `npm run db:types` and commit `src/types/database.types.ts`.
6. Update `docs/DATABASE_SCHEMA.md` (table section, policy matrix, migration list).

## Table checklist

- `id uuid primary key default gen_random_uuid()`
- `workspace_id uuid not null references public.workspaces(id) on delete cascade`
- `created_at`, `updated_at` (`timestamptz`) with the `set_updated_at` trigger
- Status columns: `text` + `check`
- Index on every foreign key, on `workspace_id`, and on each list filter + sort
- Unique constraint on external IDs: (`social_account_id`, `external_*_id`)

## Policy checklist

- One policy per operation, each `to authenticated`
- `workspace_id in (select private.user_workspace_ids())` for reads
- `private.user_workspace_ids_with_role(array[...])` for writes
- `(select auth.uid())`, never bare `auth.uid()`
- No joins inside policies
- `update` has both `using` and `with check`
- Server-only table: RLS on, no policies, `revoke all ... from anon, authenticated`
- Functions: `set search_path = ''`; helpers and worker functions in `private`

## Query rules

- User-session client by default. Admin client only in `lib/**`, `app/api/**`, `features/**/worker.ts`, with a trusted `workspace_id`.
- Always `.eq('workspace_id', ctx.workspaceId)`, named columns, cursor pagination, a `limit`.
- Multi-row state changes go in a database function, called with `rpc`.

## Migration safety

- Must work with the code that is live now: add first, use later, remove last.
- `create index concurrently` for big tables, in its own migration.
- No secrets in SQL. Cron URL and secret come from `vault.decrypted_secrets`.

Before relying on a Supabase feature you have not used in this repo, check the current official docs (https://supabase.com/docs).
