# SocialFlow AI

Multi-tenant social media management: connect accounts, compose, schedule, publish, answer comments and messages, AI writing help, automations, analytics and estimates.

Stack: Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS v4, Supabase.

- Rules for working in this repository: [`CLAUDE.md`](CLAUDE.md)
- Design and decisions: [`docs/`](docs/) — start with `docs/PROJECT_CREATION_BLUEPRINT.md`
- Build status per phase: [`docs/PROGRESS.md`](docs/PROGRESS.md)

The code has no `src/` directory: `app/`, `components/`, `features/`, `lib/`, `config/` and `types/` sit at the repository root. The documents in `docs/` were written earlier and still write `src/…`.

## Local development

Requirements: Node.js 24, Docker Desktop (for the local Supabase stack).

```bash
npm install
npx supabase start        # local Postgres, Auth, Storage, mail catcher
npm run db:reset          # apply migrations and seed data
cp .env.example .env.local   # then fill in the values printed by `npx supabase status`
npm run dev
```

Open http://localhost:3000. The local mail catcher (sign-up and reset emails) is at http://127.0.0.1:54324.

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | Start the app |
| `npm run check` | Lint, typecheck, unit tests and build — run before every commit |
| `npm run test` | Unit and component tests (Vitest) |
| `npm run test:db` | Database tests (pgTAP) — needs the local stack |
| `npm run test:integration` | Integration tests — needs the local stack |
| `npm run test:e2e` | End-to-end tests (Playwright) |
| `npm run db:reset` | Recreate the local database from migrations and seed |
| `npm run db:types` | Regenerate `types/database.types.ts` |
