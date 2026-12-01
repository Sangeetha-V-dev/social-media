# SocialFlow AI

Multi-tenant social media management: connect accounts, compose, schedule, publish, answer comments and messages, AI writing help, automations, analytics and estimates.

Stack: Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS v4, Supabase.

- Rules for working in this repository: [`CLAUDE.md`](CLAUDE.md)
- Design and decisions: [`docs/`](docs/) — start with `docs/PROJECT_CREATION_BLUEPRINT.md`
- Build status per phase: [`docs/PROGRESS.md`](docs/PROGRESS.md)

The code has no `src/` directory: `app/`, `components/`, `features/`, `lib/`, `config/` and `types/` sit at the repository root.

Status: the application is built and tested against the local Supabase stack and a mock platform server only. Nothing is deployed, no real social platform has been called, and no real AI provider has been called. See `docs/PROGRESS.md`.

## Local development

Requirements: Node.js 24 (the version CI uses; Next.js 16 needs 20.9 or later), Docker Desktop (for the local Supabase stack).

```bash
npm install
npx supabase start        # local Postgres, Auth, Storage, mail catcher
npm run db:reset          # apply migrations and seed data
npm run env:local         # writes .env.development.local from the running local stack
npm run dev
```

`npm run env:local` reads the URL and keys from `supabase status` and generates a local encryption key and cron secret (kept on later runs). The app starts with this file alone. Platform credentials, an AI key and an email provider are optional: copy `.env.example` to `.env.local` and fill in only what you need. `.env.development.local` takes priority over `.env.local` in `next dev`. Neither file is committed.

Open http://localhost:3000. The local mail catcher (sign-up and reset emails) is at http://127.0.0.1:54324. Email confirmation is on in the local stack, so a new account must be confirmed from that inbox.

Seed data (`supabase/seed.sql`) creates two workspaces with one user per role.

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | Start the app |
| `npm run check` | Lint, typecheck, unit tests and build — run before every commit |
| `npm run lint` / `npm run typecheck` | ESLint / `next typegen` and `tsc --noEmit` |
| `npm run test` | Unit and component tests (Vitest) |
| `npm run test:db` | Database tests (pgTAP) — needs the local stack |
| `npm run test:integration` | Integration tests — needs the local stack; starts nothing hosted, platforms are a mock server |
| `npm run test:e2e` | End-to-end tests (Playwright) — needs the local stack; builds and starts the app itself. On a machine with limited memory run `npm run test:e2e -- --workers=1` |
| `npm run db:reset` | Recreate the local database from migrations and seed |
| `npm run db:types` | Regenerate `types/database.types.ts` |
| `npm run env:local` | Write `.env.development.local` from the running local stack |
