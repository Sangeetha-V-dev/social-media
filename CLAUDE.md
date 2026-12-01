# SocialFlow AI

Multi-tenant social media management SaaS: connect accounts, compose, schedule, publish, comments, inbox, AI writing help, automations, analytics, predictions.

The full blueprint is in `docs/`. **This project has no `src/` directory**: `app/`, `components/`, `features/`, `lib/`, `config/` and `types/` sit at the repository root. `docs/PROGRESS.md` records what is built. Start with `docs/PROJECT_CREATION_BLUEPRINT.md`. Before working on an area, read its document:

| Working on | Read |
|---|---|
| Any feature | `docs/PROJECT_REQUIREMENTS.md` (module section), `docs/DEVELOPMENT_ROADMAP.md` (phase) |
| Structure, data flow, scheduling, AI, predictions | `docs/PROJECT_ARCHITECTURE.md` |
| Where a file goes | `docs/PROJECT_FOLDER_STRUCTURE.md` |
| Tables, RLS, migrations | `docs/DATABASE_SCHEMA.md` |
| Server Actions, Route Handlers, RPC | `docs/API_DOCUMENTATION.md` |
| A social platform | `docs/SOCIAL_API_INTEGRATIONS.md` |
| Auth, permissions, secrets, webhooks | `docs/SECURITY_ARCHITECTURE.md` |
| UI | `docs/UI_UX_GUIDELINES.md` |
| Tests | `docs/TESTING_STRATEGY.md` |
| Environments, cron, release | `docs/DEPLOYMENT_GUIDE.md` |

## Technology restrictions (do not break these)

- **Allowed:** Next.js 16 App Router (16.4.5+), React 19, TypeScript, Tailwind CSS v4, Supabase (Postgres, Auth, Storage, Realtime, Cron, Vault), Vercel, Zod, `clsx`, `tailwind-merge`, `lucide-react`.
- **Not allowed:** Express, NestJS, Python, Redis, any separate backend or worker service, a separate Vite app, Bootstrap, Material UI, Chakra UI, Ant Design, any UI component framework, CSS Modules, a Postgres driver or ORM.
- A new dependency needs a written reason in the pull request. Prefer the platform and small in-house code.
- Social platforms: official documented APIs only. No scraping, no browser automation, no unofficial endpoints. If the API cannot do it, the product does not offer it.

## Commands

```bash
npm run dev                # start Next.js (Turbopack)
npm run build              # production build
npm run lint               # eslint  (there is no `next lint`)
npm run typecheck          # next typegen && tsc --noEmit
npm run test               # Vitest unit + component tests
npm run test:integration   # needs `npx supabase start` (local stack + mock platform server)
npm run test:db            # pgTAP via `supabase test db`
npm run test:e2e           # Playwright; builds the app first, needs `npx supabase start`. Use `-- --workers=1` on a machine with limited memory
npm run check              # lint + typecheck + test + build  (run before every commit)

npx supabase start                    # local database, auth, storage, mail (Docker)
npm run env:local                     # write .env.development.local from the running local stack
npx supabase migration new <name>     # create a migration
npm run db:reset                      # apply all migrations + seed locally
npm run db:types                      # regenerate types/database.types.ts
```

## Folder rules

```
app/            routing only: thin pages, layouts, loading/error files, Route Handlers
components/     ui/ (primitives)  layout/  forms/  charts/  shared/   — no data fetching
features/<x>/   components/  actions.ts  queries.ts  schemas.ts  types.ts  worker.ts
lib/            supabase/  dal/  social/  ai/  prediction/  security/  notifications/  audit/  utils/
config/         env.ts (Zod-validated), site.ts, platforms.ts, limits.ts
types/          database.types.ts (generated — never edit by hand)
supabase/           migrations/  tests/  seed.sql  config.jsonc
```

- Workspace pages live under `app/(app)/w/[workspaceSlug]/`.
- UI mutations are **Server Actions** in `features/*/actions.ts`. Reads are **Server Components** calling `features/*/queries.ts`.
- **Route Handlers** exist only for third-party callers: `/auth/*`, `/api/social/*/callback`, `/api/webhooks/*`, `/api/cron/*`, `/api/exports/*`.
- `features/A` imports another feature only through its `queries.ts`, `types.ts` or `components/`.
- `lib/` never imports from `features/`, `components/` or `app/`.
- Do not create empty folders or placeholder files.

## Naming

- Files and folders: `kebab-case`. Components: `PascalCase`, named exports. Default exports only where Next.js requires them.
- Server Actions end in `Action` (`schedulePostAction`). Queries start with `get`, `list`, `count`. Zod schemas end in `Schema`. DTO types end in `Dto`.
- Database: `snake_case`, plural tables. Environment variables: `SCREAMING_SNAKE_CASE`.

## TypeScript rules

- `strict` and `noUncheckedIndexedAccess` are on. No `any`; use `unknown` and narrow. No `@ts-ignore`; `@ts-expect-error` needs a comment.
- Validate every external input with Zod (forms, params, webhooks, platform responses, AI output). Infer types from schemas.
- Server Actions return `ActionResult<T>` (`{ ok: true, data }` or `{ ok: false, error }`). Do not throw for expected problems.
- `cookies()`, `headers()`, `params`, `searchParams` are async: always `await`.
- Server-only modules start with `import 'server-only'`.
- Read environment variables only through `config/env.ts`.

## Next.js rules

- The request interceptor is `proxy.ts` (Next.js 16). There is no `middleware.ts`.
- `proxy.ts` only refreshes the session and does an optimistic redirect. It is not a security boundary. Layouts are not a security boundary either.
- Default to Server Components. Add `'use client'` only to interactive leaves.
- Cache Components is on. **Never put `'use cache'` on workspace data.** Wrap runtime data in `<Suspense>` with a skeleton.
- Every route segment with data has `loading.tsx` and `error.tsx`.
- Background work runs in `/api/cron/*` handlers (respond `202`, work in `after()`), never in a user request.

## Tailwind CSS rules

- Tailwind v4 utilities only. Tokens are in `app/globals.css` under `@theme`. There is no `tailwind.config.*`.
- Use semantic tokens (`bg-surface`, `text-muted`, `border-border`, `bg-primary`). No raw hex values and no raw palette classes in components.
- Always give borders a colour (`border border-border`); the v4 default is `currentColor`.
- Use v4 names: `shadow-xs`, `rounded-xs`, `outline-hidden`, `ring-3`, `bg-black/50`.
- Merge classes with `cn()`. Reuse `components/ui` before writing new markup.
- Dark mode works through tokens; use `dark:` only for real exceptions.
- No custom CSS unless a utility cannot express it; if so, put it in `globals.css` with a one-line reason.
- Every screen needs loading, empty and error states and must work with a keyboard.

## Supabase rules

- Four clients: `lib/supabase/client.ts` (browser), `server.ts` (user session), `proxy.ts` (`updateSession`), `admin.ts` (secret key). Create a new client per request.
- Verify users on the server with `supabase.auth.getClaims()`. **Never trust `getSession()` in server code.**
- Use the user-session client by default so RLS applies. Use the admin client only in `lib/**`, `app/api/**` and `features/**/worker.ts`, and always filter by a trusted `workspace_id`.
- Every table: `workspace_id`, RLS enabled, a policy per operation with `to authenticated`, `(select auth.uid())`, and `workspace_id in (select private.user_workspace_ids())`. Index every policy column and foreign key.
- Still add `.eq('workspace_id', …)` in queries. Select named columns, never `*`. Paginate with cursors.
- Schema changes only through migrations in `supabase/migrations/`. Never edit an applied migration. Table + RLS + policies + pgTAP test go in the same pull request.
- Migrations must be backward compatible with the currently deployed code (expand, then contract).
- After a schema change run `npm run db:types` and commit the result.
- Use the new keys: `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` and `SUPABASE_SECRET_KEY`.

## Security rules

- Every Server Action and Route Handler is a public endpoint. Each one: session → workspace membership → `requirePermission` → Zod validation → work → audit log.
- Never expose `SUPABASE_SECRET_KEY`, encryption keys, platform app secrets or the AI key to the browser. Only safe values get `NEXT_PUBLIC_`.
- Social tokens are stored only as AES-256-GCM ciphertext in `social_account_credentials` and are decrypted only in `lib/social/oauth/tokens.ts`.
- Never log tokens, cookies, authorization headers or passwords. Use `lib/logger.ts`.
- Webhooks: read the raw body with `await request.text()`, verify the signature in constant time, then parse. Cron routes: verify `Authorization: Bearer <CRON_SECRET>` first.
- OAuth: single-use `state` bound to user and workspace; PKCE where supported.
- Treat comments, messages, platform data and AI output as untrusted text. No `dangerouslySetInnerHTML`.
- AI-written public replies and direct messages need human approval unless a workflow has the audited auto-send opt-in.
- Never invent metrics, predictions, accuracy numbers or platform capabilities. Show missing data as missing.

## Testing

- Run `npm run check` before every commit.
- New table → pgTAP tests for RLS (per role and cross-tenant). New Server Action → tests for unauthenticated, forbidden, invalid input.
- Adapters are tested with recorded fixtures and a mock server. CI never calls real platforms.
- Async Server Components are covered by Playwright, not Vitest.

## Git conventions

- Branches: `feature/<short-name>`, `fix/<short-name>`, `chore/<short-name>` from `develop`. `main` is production.
- Conventional Commits: `feat(posts): add variant validation`, `fix(scheduler): …`, `chore:`, `docs:`, `test:`, `refactor:`, `db:` for migrations.
- Small pull requests with: what changed, why, how it was tested, screenshots for UI, migration notes.
- Never commit `.env*` files (except `.env.example`), tokens, or real platform responses that contain personal data.

## Implementation workflow

1. Find the phase in `docs/DEVELOPMENT_ROADMAP.md`. Read the module section and the related docs.
2. For a social platform or framework API: re-check the current official documentation first. Do not rely on memory or old tutorials. Record changes in `docs/SOCIAL_API_INTEGRATIONS.md`.
3. Database first: migration + RLS + pgTAP test → `npm run db:reset` → `npm run db:types`.
4. Server next: schemas → queries → actions (with tests).
5. UI last: Server Component page → client components → loading, empty, error states.
6. Run `npm run check` and the relevant integration and E2E tests.
7. Update the docs that the change affects in the same pull request.
8. Use the review agents in `.claude/agents/` before asking for human review.

## Project skills and agents

Project-specific skills (`.claude/skills/`): `supabase-database`, `social-api-integration`, `security-review`.
Project-specific agents (`.claude/agents/`): `database-reviewer`, `security-reviewer`, `integration-researcher`.

General-purpose skills and agents installed from `claude-code-templates`:

| Name | Type | Use for |
|---|---|---|
| `ui-ux-pro-max` | skill | Design direction: styles, palettes, typography, UX guidelines |
| `senior-frontend` | skill | Building, changing or reviewing any UI code |
| `senior-backend` | skill | General backend guidance: query optimisation, API design, security practices |
| `fullstack-developer` | agent | Features that span database, server and UI |

These are generic and not written for this project. **This file and `docs/` always win where they disagree.** In particular:

- Ignore any suggestion of Express, Python, GraphQL, Redis, Drizzle or another ORM, shadcn/ui or another UI framework (see Technology restrictions).
- Do not run `senior-backend`'s `api_scaffolder.py` or `database_migration_tool.py`. Schema changes go only through `supabase/migrations/`.
- Map palettes and styles from `ui-ux-pro-max` onto the semantic tokens in `globals.css`; no raw hex values or palette classes in components.

Other topics from the brief (architecture, Next.js, Tailwind, testing, deployment) are covered by this file and `docs/`; separate skills for them would only repeat the documents.
