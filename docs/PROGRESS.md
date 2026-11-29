# SocialFlow AI — Progress checklist

Tracks the twelve phases of `DEVELOPMENT_ROADMAP.md`. "Done" means written and verified by an automated check that is named in the note. "Blocked" names what is missing.

Legend: `[x]` done and verified · `[~]` written, not fully verified · `[ ]` not started · `[!]` blocked

## Phase 1 — Project foundation and design system

- [x] Next.js 16 app, strict TypeScript, `@/*` alias, no `src/` directory
- [x] `next.config.ts`: Cache Components, typed routes, security headers
- [x] Design tokens in `app/globals.css`; contrast measured for both themes (`lib/utils/contrast.test.ts`)
- [x] Fonts through `next/font`; theme class set before first paint from the `theme` cookie
- [x] ESLint flat config with import-boundary rules; Vitest; Playwright config; CI workflow
- [x] `cn()`, `ActionResult` helpers
- [ ] `components/ui` primitives and `/dev/components` showcase
- [ ] `config/env.ts`, logger, security helpers, permission matrix, timezone and retry utilities
- [ ] Application shell: sidebar, header, mobile navigation
- [x] Public pages: landing, features, pricing, privacy, terms, data deletion; not-found and error pages
- [ ] Playwright smoke test and accessibility scan

## Phase 2 — Authentication and workspace management

- [ ] Local Supabase stack running
- [ ] Supabase clients, `proxy.ts`, Data Access Layer
- [ ] Auth pages and Server Actions; `/auth/confirm`, `/auth/callback`
- [ ] Migrations: profiles, plans, workspaces, members, invitations, RLS
- [ ] Onboarding, workspace switcher, team page, profile and workspace settings

## Phase 3 — Database and security foundation

- [ ] Audit log, notifications, rate limit, usage counters (migrations + helpers)
- [ ] Encryption module, cron auth, job heartbeats
- [ ] Realtime notifications bell
- [ ] CSP with nonce (report-only)
- [ ] `db-migrate.yml` workflow

## Phase 4 — Social account connections

- [ ] Shared adapter layer, OAuth state, token store
- [ ] Facebook, Instagram, LinkedIn, YouTube OAuth adapters (fixtures + mock server)
- [ ] Connect, select, disconnect flows; refresh-tokens cron
- [!] Real connections — need platform developer apps and credentials

## Phase 5 — Dashboard and account management

- [ ] Dashboard widgets, account health, settings pages, audit log viewer, notifications page

## Phase 6 — Content creation and media library

- [ ] Media upload and library
- [ ] Composer with variants, validation, previews; posts list and detail; approvals

## Phase 7 — Post scheduling and publishing

- [ ] Scheduling functions, calendar, publisher worker, `/api/cron/publish`
- [ ] `publish()` per Tier 1 adapter

## Phase 8 — Comments and unified inbox

- [ ] Webhook route, engagement sync, comments and inbox pages

## Phase 9 — AI content studio

- [ ] Provider adapter, prompts, guardrails, AI Studio, reply suggestions
- [!] Real AI calls — need an AI provider API key

## Phase 10 — Automation workflows

- [ ] Definition schema, engine worker, builder UI, approvals

## Phase 11 — Analytics and prediction engine

- [ ] Metrics sync, charts, analytics page, export
- [ ] Prediction library, training job, predictions page

## Phase 12 — Testing and production deployment

- [ ] Full regression, security review
- [!] Production setup — needs approval (deployment, paid plans, platform app review)
