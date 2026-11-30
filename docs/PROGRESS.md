# SocialFlow AI — Progress checklist

Tracks the twelve phases of `DEVELOPMENT_ROADMAP.md`. "Done" means written and verified by an automated check that is named in the note. "Blocked" names what is missing.

Legend: `[x]` done and verified · `[~]` written, not fully verified · `[ ]` not started · `[!]` blocked

Last full verification (2026-11-30): 1,725 unit tests, 1,204 pgTAP tests, 57 end-to-end tests on desktop and 57 at phone size, lint, typecheck and production build all pass. Everything runs against the local Supabase stack.

## Phase 1 — Project foundation and design system

- [x] Next.js 16 app, strict TypeScript, `@/*` alias, no `src/` directory
- [x] `next.config.ts`: Cache Components, typed routes, security headers
- [x] Design tokens in `app/globals.css`; contrast measured for both themes (`lib/utils/contrast.test.ts`)
- [x] Fonts through `next/font`; theme class set before first paint from the `theme` cookie
- [x] ESLint flat config with import-boundary rules; Vitest; Playwright; CI workflow (not yet run on GitHub)
- [x] `components/ui` primitives, shared composites and `/dev/components` showcase (unit tests)
- [x] `config/env.ts`, logger, security helpers, permission matrix, timezone and retry utilities (unit tests)
- [x] Application shell: sidebar, header, mobile navigation (`tests/e2e/shell.spec.ts`)
- [x] Public pages, not-found and error pages; accessibility scan (`tests/e2e/public-pages.spec.ts`)
- [ ] Known limits: popovers have no collision handling; toasts sit behind an open dialog; platform icons are text monograms

## Phase 2 — Authentication and workspace management

- [x] Local Supabase stack; Supabase clients, `proxy.ts`, Data Access Layer
- [x] Auth pages and Server Actions; `/auth/confirm`, `/auth/callback` (`tests/e2e/auth.spec.ts`)
- [x] Migrations: profiles, plans, workspaces, members, invitations, RLS (pgTAP)
- [x] Onboarding, workspace switcher, team page, profile and workspace settings (`workspaces.spec.ts`, `team.spec.ts`)
- [ ] CAPTCHA on auth forms — no provider chosen
- [ ] Invitation return path after registering from an invitation link
- [!] Custom SMTP and hosted Supabase Auth settings — hosted project not configured (local only)

## Phase 3 — Database and security foundation

- [x] All 16 migrations: 29 tables, RLS, RPCs, storage, realtime, cron (1,204 pgTAP tests)
- [x] Audit log, notifications, rate limit, usage counters: helpers wired into team and workspace actions
- [x] Encryption module, cron auth, job heartbeats, shared cron route helper
- [x] Realtime notifications bell
- [ ] CSP with nonce (report-only) — static security headers are in place, CSP is not
- [ ] `db-migrate.yml` workflow — needs approval (it would deploy to the hosted project)

## Phase 4 — Social account connections

- [x] Shared adapter layer, OAuth state, token store; Facebook, Instagram, LinkedIn, YouTube adapters (fixtures only)
- [~] Connect, select, disconnect flows; refresh-tokens cron; mock platform server — in progress
- [!] Real connections — need platform developer apps and credentials
- [!] LinkedIn posting endpoint unconfirmed for self-serve apps; LinkedIn Company Pages need LinkedIn's vetted app

## Phase 5 — Dashboard and account management

- [~] Dashboard widgets, settings pages, audit log viewer, notifications page, command palette — in progress

## Phase 6 — Content creation and media library

- [~] Media upload and library; composer with variants, validation, previews; posts list and detail; approvals — in progress

## Phase 7 — Post scheduling and publishing

- [x] Scheduling tables and functions (pgTAP); `publish()` per Tier 1 adapter (fixtures)
- [ ] Schedule dialog, calendar, publisher worker, `/api/cron/publish`

## Phase 8 — Comments and unified inbox

- [x] Adapter comment, message and webhook methods (fixtures)
- [~] Webhook route, engagement sync, comments and inbox pages — in progress

## Phase 9 — AI content studio

- [x] Provider adapter, prompts, guardrails, usage tracking, fake provider (unit tests)
- [ ] AI Studio page, composer assistant, reply suggestions, credits
- [!] Real AI calls — need an AI provider API key

## Phase 10 — Automation workflows

- [x] Tables and claim functions (pgTAP)
- [ ] Definition schema, engine worker, builder UI, approvals

## Phase 11 — Analytics and prediction engine

- [x] Prediction library and SVG charts (unit tests; synthetic-pattern and pure-noise tests)
- [~] Metrics sync, analytics page, export, training job, predictions page — in progress

## Phase 12 — Testing and production deployment

- [ ] Full regression, security review, documentation pass
- [!] Production setup — needs approval (deployment, paid plans, platform app review)
