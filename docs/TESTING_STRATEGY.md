# SocialFlow AI — Testing Strategy

> Part of the SocialFlow AI blueprint. Read `PROJECT_CREATION_BLUEPRINT.md` first.
> Research date: 2026-11-28.
> Updated 2026-11-30 to what exists in the repository. This document lists the test files and what their test titles cover; it does not record results of a run. Where a planned test or tool was not built, the section says so. There is no `src/` directory; paths start at the repository root.

## 1. Goals

1. Prove that tenants are isolated.
2. Prove that publishing happens exactly once.
3. Catch regressions in platform adapters without calling real platforms in CI.
4. Keep the suite fast enough that people run it before every commit.

## 2. Test layers

| Layer | Tool | What it covers | Where | Runs |
|---|---|---|---|---|
| Static | TypeScript (`next typegen && tsc --noEmit`), ESLint | Types, import boundaries, banned patterns | whole repo | `npm run check`, CI |
| Unit | Vitest (`vitest.config.mts`, `jsdom`) | Pure logic: validators, mappers, timezone, retry policy, prediction maths, permission matrix, encryption, prompt builders; Server Actions, workers and Route Handlers with the database and adapters replaced by test doubles | `{app,components,config,features,hooks,lib}/**/*.test.ts` and `instrumentation.test.ts` (about 150 files) | `npm run check`, CI |
| Component | Vitest + Testing Library (`jsdom`) | Interactive **client** components: Dialog, DropdownMenu, Tabs, Combobox, DataTable, DateTimePicker, Toast, charts, shell parts, some feature components | `**/*.test.tsx`, same run as the unit tests | `npm run check`, CI |
| Database | pgTAP through `supabase test db` | RLS policies, functions, constraints, sequential concurrency | `supabase/tests/*.sql` (13 files) | `npm run test:db`, CI |
| Integration | Vitest (`vitest.integration.config.mts`, Node environment) + local Supabase + mock platform server | Workers, queries and the webhook route against a real local database; adapters against the mock platform | `tests/integration/*.test.ts` (10 files) | `npm run test:integration`, **local only — not in CI** |
| End-to-end | Playwright (`chromium` and `mobile` projects) | Real user flows in a browser against a production build, the local Supabase stack, the mock platform server and the fake AI provider | `tests/e2e/*.spec.ts` (18 specs) | `npm run test:e2e`, **local only — not in CI** |
| Accessibility | `@axe-core/playwright` inside three specs | WCAG 2.0–2.2 A/AA rules on the public pages, the auth pages and the dashboard | inside E2E | with E2E |
| Manual platform checks | Checklist | One real action per platform on staging | release checklist | not done: there is no staging environment and no real platform app |

**Important rule from the Next.js docs:** Vitest does not support async Server Components. They are tested through E2E tests. Unit tests target the functions those components call (`queries.ts`, mappers).

Playwright runs against a production build (`npm run build && npm run start`, started by `playwright.config.ts`), not the dev server. With Cache Components, a previous route can stay in the DOM while hidden, so locators must be visibility-aware (`getByRole`, `filter({ visible: true })`).

### 2.1 Test helpers

| File | What it does |
|---|---|
| `tests/helpers/local-supabase-env.mjs` | Reads the URL and keys of the **local** stack from `npx supabase status -o env` and returns the environment the app needs (`getLocalSupabaseEnv()`). Generates a local encryption key and cron secret once and reuses them from `.env.development.local`. Throws if the stack is not running. Used by both test configs. |
| `tests/helpers/write-local-env.mjs` | `npm run env:local`: writes `.env.development.local` for `next dev` from the same values. |
| `tests/helpers/mock-platform/server.mjs` | Mock of the four Tier 1 platforms' OAuth and publishing endpoints on `127.0.0.1:4571`, plain `node:http`. The app reaches it through `SOCIAL_API_BASE_URL_OVERRIDE`, which turns `https://graph.facebook.com/…` into `http://127.0.0.1:4571/graph.facebook.com/…`. Scenarios are chosen by cookies (OAuth: `single`, `multi`, `none`, `cancel`, `exchange_fail`) or by the scenario segment of the fake access token (publishing: `publish_validation`, `publish_auth`, `publish_rate_limit`, `publish_server_error`, `publish_timeout`, `publish_timeout_lost`, `publish_slow`, `publish_upload`; refresh: `refresh_revoked`). Control routes: `/__health`, `/__requests`, `/__posts`, `/__reset`, `/__media`. It never calls a real platform and never fetches a media URL. |
| `tests/helpers/mock-platform/env.mjs` | The mock's address and `getMockPlatformEnv()`: made-up app ids and secrets plus `SOCIAL_API_BASE_URL_OVERRIDE`. `config/env.ts` refuses that variable when `VERCEL_ENV` is `production`. |
| `tests/helpers/mock-platform/global-setup.ts`, `start.mjs` | Playwright global setup that starts and stops the mock; a script to run it alone. |
| `tests/helpers/mailpit.ts` | Reads confirmation, recovery and invitation links from the local mail catcher (Mailpit, port 54324). |
| `tests/helpers/server-only-stub.ts`, `vitest-setup.ts` | Alias target for `server-only`; jest-dom matchers, cleanup and the `<dialog>` methods jsdom lacks. |
| `tests/e2e/engagement-helpers.ts` | Seed-user constants and a secret-key client that refuses any Supabase URL that is not `127.0.0.1` or `localhost`. Specs use it to insert and remove their own rows. |
| `lib/social/testing/*`, `features/engagement/testing/fake-db.ts`, `features/workspaces/test-support.ts` | In-memory stand-ins for the Supabase client used by unit tests. |

Not built: `tests/helpers/factories.ts`, a Playwright setup project that signs in each role once (each spec signs in itself; some store the browser state per spec), and a volume seed script.

## 3. What must be tested, by risk

Each subsection keeps the original requirement and then says what exists.

### 3.1 Tenant isolation (highest risk)

For **every** table in `public` and every storage bucket, pgTAP checks:

| Check | Expected |
|---|---|
| RLS is enabled | true |
| Member of workspace B selects rows of workspace A | 0 rows |
| Member of B inserts a row with `workspace_id = A` | error |
| Member of B updates or deletes a row of A | 0 rows affected |
| Each role of workspace A against the policy matrix | allowed or denied exactly as in `DATABASE_SCHEMA.md` section 6.4 |
| Anonymous role | no access |
| Server-only tables (`social_account_credentials`, `oauth_states`, `webhook_events`, `rate_limit_counters`) with any user session | no access |

As built:

- The shared helper is `supabase/tests/000_helpers.sql`. It creates the `tests` schema with `tests.create_fixtures()` (two workspaces, one user per role in each, one row in every table for each workspace), `tests.id()`, `tests.authenticate_as()`, `tests.run_as()` and a table registry.
- `001_schema_security.sql` is the catalog-level meta-test: RLS on every table, grants, and every `public` table must have a place in the test registry.
- `010_cross_tenant.sql` is driven by that registry: for every tenant table the **owner** of workspace B and the anonymous role try select, insert, update and delete on workspace A's rows.
- The per-role policy matrix is in the per-area files (section 3.10).

E2E adds cross-tenant checks through the UI: a member of `acme` gets not-found for every `globex` page (`workspaces.spec.ts`), another tenant's workspace is not found (`shell.spec.ts`), a conversation of another workspace is not found (`inbox.spec.ts`), an account id from another workspace falls back to an own account (`predictions.spec.ts`). Integration tests add "shows nothing to a member of another workspace" for the analytics queries, the comment queries and the webhook-created comment. **Not built:** an E2E test that calls a Server Action with an id from another workspace and expects `NOT_FOUND`.

### 3.2 Publishing correctness

| Scenario | Planned layer | Expected | Where it is tested |
|---|---|---|---|
| Two sessions call `claim_due_publish_jobs` at the same time | pgTAP / integration | No job returned twice | pgTAP `070_scheduling.sql` (two claims in a row; pgTAP has one session). Parallel: next row. |
| Cron route called 10 times in parallel | integration | Each post published once at the mock platform | `publisher-worker.test.ts`: "publishes a due post exactly once when the worker is invoked 10 times at the same moment". The worker function is invoked, not the HTTP route. |
| Worker dies after claim | integration | Job reclaimed after lock expiry, no duplicate | `publisher-worker.test.ts`: "a worker killed after sending: the job is reclaimed when its lock expires and no duplicate is published"; "a worker killed mid-attempt whose post cannot be found waits for a person instead of sending again" |
| Platform returns 500, then 200 | integration | Retry after backoff, success, two attempt rows | `publisher-worker.test.ts`: "retries a platform that answers 500 with growing delays…"; unit `features/scheduler/worker.test.ts` (retries) |
| Platform returns 429 with reset header | integration | Next attempt scheduled at reset time | `publisher-worker.test.ts`: "honours the reset time of a rate limit"; unit tests for the reset-in-the-past and longer-wait cases |
| Token expired | integration | No retry, account `needs_reauth`, notification | `publisher-worker.test.ts`: "stops without a retry when the platform rejects the token…"; "does not call the platform with an expired token that cannot be refreshed" |
| Validation error from platform | integration | `failed` at once with reason | unit `features/scheduler/worker.test.ts`: "permanent (validation): fails at once without a retry and tells people once"; pgTAP `070` (validation error); adapter level in `publisher-mock-platform.test.ts` |
| Timeout after request sent | integration | `needs_verification`; `findRecentPost` hit → marked published; miss → waits for user | `publisher-worker.test.ts`: both cases; `publisher-mock-platform.test.ts`: "findRecentPost after a lost answer" per platform |
| Multi-step flow (container processing) | integration | `continue` saves state, next run finishes, one post | unit `worker.test.ts`: "continue: saves the state…"; pgTAP `070` (`continue_publish_job`); `publisher-mock-platform.test.ts`: "facebook reel: slow processing continues until Meta reports it published" (adapter level) |
| Max attempts reached | integration | `failed`, one notification (dedupe) | pgTAP `070` ("Attempts used up"); unit `worker.test.ts` ("unknown errors retry once after 5 minutes and then fail"). Not an integration test. |
| Job older than the missed-window threshold | integration | Marked failed "missed window", not published | pgTAP `070` (`fail_missed_publish_jobs`); unit `worker.test.ts`: "reports jobs that missed their window once" |
| Cancel before claim / after claim | pgTAP | Cancelled / `CONFLICT` | pgTAP `070` ("cancel_scheduled_post (before claim)", "A job in processing cannot be cancelled or moved") |
| Account disconnected with pending jobs | integration | Jobs cancelled | Not found as an integration test. pgTAP `070` covers the related "jobs of accounts that need a reconnect are skipped". Not verified beyond that. |
| Wrong or missing cron secret | integration | 401, no work | unit `app/api/cron/*/route.test.ts` (one per cron route) and `lib/security/cron-auth.test.ts`. Not an integration test. |

Also covered and not in the original table: "does nothing while publishing is paused", "closes a job whose variant already has an external post id without calling the platform" (both integration), and the batch limits, time budget and token-free attempt rows (unit).

### 3.3 Time zones

Table-driven unit tests for `lib/utils/timezone.ts` are in `lib/utils/timezone.test.ts`:
- Zones with positive, negative, half-hour and 45-minute offsets (for example `Asia/Kolkata`, `Asia/Kathmandu`, `America/St_Johns`).
- Daylight-saving start (non-existent local time → rejected) and end (ambiguous local time → first occurrence) for `America/New_York` and `Europe/London`.
- Round trip: local → UTC → local returns the input.
- Calendar day boundaries: a post at 23:30 local appears on the correct local day.

The file exists; this pass did not check it case by case against the list above.

### 3.4 Authentication and authorization

- E2E (`auth.spec.ts`): register and confirm through the local mail catcher, sign-up with an existing address, login, wrong password, redirect back to the requested page, unsafe `next` ignored, forgot and reset password, the same answer for an unknown address, invalid confirmation link, reset page without a session, field validation. Sign-out is in `shell.spec.ts`. An **expired** link is not tested separately from an invalid one.
- Unit: permission matrix in `lib/dal/permissions.test.ts`.
- Server Actions: every feature with an `actions.ts` has an `actions.test.ts` next to it (unit level, with test doubles — not integration). **Not built:** the generic test that iterates over an exported registry of actions; whether each single action has the unauthenticated, forbidden and invalid-input cases was not verified in this pass.
- Role checks through the UI: viewer tests in `accounts`, `ai-replies`, `ai-studio`, `analytics`, `comments`, `inbox`, `media`, `posts`, `scheduling`, `shell`, `team` and `workspaces` specs; "the server refuses team changes from a viewer, whatever the interface shows" (`team.spec.ts`); "a viewer has no export button and the server refuses the export" (`analytics.spec.ts`).

### 3.5 Security controls

| Control | Test | Exists as |
|---|---|---|
| Encryption | Round trip; tampered tag fails; wrong row ID fails; unknown key version fails; two encryptions of the same value differ | `lib/security/encryption.test.ts` |
| OAuth state | Missing, expired, reused, wrong user → rejected | `lib/social/oauth/oauth.test.ts`; E2E "a callback URL cannot be used twice" |
| Webhook signatures | Known-answer vectors per platform; one changed byte → 401 | adapter tests in `lib/social/**`; `app/api/webhooks/[platform]/route.test.ts`; integration "rejects a wrong signature with 401 and stores nothing" |
| Cron secret | Constant-time helper; previous secret accepted during rotation | `lib/security/cron-auth.test.ts` (rotation case not verified in this pass) |
| Rate limiting | Limit reached returns `RATE_LIMITED`; window resets; concurrent calls do not exceed the limit | `lib/security/rate-limit.test.ts`, pgTAP `040_rate_limit_and_usage.sql`. A concurrent test of `check_rate_limit` was not found. |
| Log redaction | Logger given objects with `token`, `authorization`, `password` keys outputs `[redacted]` | `lib/logger.test.ts` |
| Secrets in bundle | CI step searches the built client output for known secret names and key prefixes | **Not built.** |
| Safe redirect | `//evil.example`, `https://evil.example`, `/\evil` rejected | `lib/security/safe-redirect.test.ts`; E2E "an unsafe `next` value is ignored after sign-in" |
| Headers | E2E checks CSP, HSTS, `X-Content-Type-Options`, frame protection on a page response | **Not built.** No CSP is implemented; the other headers are set in `next.config.ts` and are not asserted by a test. |
| XSS | E2E posts a comment fixture containing `<script>` and an `onerror` image; asserts it renders as text and no dialog fires | `comments.spec.ts`: "renders a hostile comment as text and links only its http(s) address"; unit `features/engagement/linkify.test.tsx` |

### 3.6 Platform adapters

- Real platforms are **never** called from tests. Both test configs take their environment from the local stack and the mock platform; the E2E account spec also aborts every browser request that is not to this machine.
- Each adapter has fixture-based unit tests (`lib/social/<platform>/<platform>.test.ts`) with responses stored in `tests/fixtures/<platform>/`. The fixtures hold made-up ids, names and tokens (for example "Fake Bakery (test page)"); they are not recordings from a real account. Whether their shapes match live responses can only be confirmed with a real platform app, which does not exist yet.
- The mock HTTP server (section 2.1) is used by the integration tests and by the `accounts` and `scheduling` E2E specs.
- All adapters require `https` media URLs (`isHttpsUrl` in `lib/social/validation.ts`; the issue is `media_url_not_public`) and the local stack serves Storage over `http://127.0.0.1`, so **media publishing cannot be exercised end to end against the local stack**. Media flows are tested at adapter level only (`publisher-mock-platform.test.ts`, "media flows").
- **Contract drift check (manual):** not done; it needs a staging environment and a test account per platform. Platform versions with sunset dates are constants (`META_GRAPH_VERSION_SUNSET` in `lib/social/meta-shared/graph.ts`, `LINKEDIN_DEFAULT_API_VERSION_SUNSET` in `lib/social/linkedin/constants.ts`) and `lib/social/shared.test.ts` fails 60 days before a sunset date. The Meta date is `null` when Meta has not published one, and the test then passes without checking.

### 3.7 AI features

- The fake provider is `lib/ai/providers/fake.ts`, selected with `AI_PROVIDER=fake`. Every text it returns carries "FAKE AI OUTPUT" and the UI labels it "Synthetic test output". The E2E run always uses it.
- Unit: prompt builders with a snapshot per version (`lib/ai/prompts/prompts.test.ts`), structured output parsing (`structured.test.ts`), guardrails (`guardrails.test.ts`), credit accounting (`usage.test.ts`), the Anthropic adapter with `fetch` replaced (`providers/anthropic.test.ts`).
- Concurrency of credits: integration "consume_ai_credits under concurrent requests — lets exactly the remaining credits through".
- Prompt-injection cases: the approval gate is tested in `automations-engine.test.ts` ("the AI draft becomes a pending suggestion and the run waits for approval; nothing is sent"). A dedicated set of injection fixtures was not found; not verified.
- The evaluation set against the real provider has **not** been run: there is no AI provider key.

### 3.8 Prediction engine

Unit tests in `lib/prediction/*.test.ts` with the generator in `synthetic.fixture.ts`; `features/predictions/model.test.ts` and `worker.test.ts`. Integration: `predictions-train.test.ts`.

- Synthetic data with a known effect → the model must recover direction and rough size.
- Pure-noise data → "no improvement over baseline", confidence `low`.
- Below-threshold data → `insufficient_data`, no numbers. Also E2E: `predictions.spec.ts` checks that the seeded workspace shows "Not enough data yet" and no numbers.
- Hand-computed expected values for the mathematical functions (`stats.test.ts`).
- Time-based split never puts a later post in the training set.

The files exist; this pass did not map each bullet to a named test.

### 3.9 UI behaviour

- Component tests for keyboard interaction of the in-house primitives exist (`components/ui/*.test.tsx`).
- E2E for the main journeys: see section 3.11.
- Empty states: checked for the dashboard of a new workspace, analytics without snapshots and predictions without history. **Not built:** visiting every page with an empty workspace, and forcing a query error to exercise each error boundary.
- Axe: the six public pages, four auth pages, and the dashboard in light and dark themes; one public page with the dark-theme cookie. **Not built:** an axe scan on every main workspace page.
- Responsive: the `mobile` Playwright project (Pixel 7) runs every spec; `shell.spec.ts` checks 768 and 1440 px for horizontal scrolling and has phone-width tests; `inbox.spec.ts` covers thread navigation at phone width. There is no explicit 360 px check.

### 3.10 Database test files

| File | Covers |
|---|---|
| `000_helpers.sql` | The `tests` schema: fixtures, `authenticate_as`, `run_as`, table registry. The only file that commits. |
| `001_schema_security.sql` | Catalog checks: RLS on every table, grants, every table registered for testing. |
| `010_cross_tenant.sql` | Owner of workspace B and anonymous against every tenant table of workspace A. |
| `020_core_rls_and_rpcs.sql` | `profiles`, `subscription_plans`, `workspaces`, `workspace_members`, `workspace_invitations`: policy matrix per role, workspace RPCs. |
| `030_activity_notifications_realtime.sql` | `activity_logs` (append-only), `notifications`, Realtime channel authorization. |
| `040_rate_limit_and_usage.sql` | `check_rate_limit`, usage counters. |
| `050_accounts_media_storage.sql` | `social_accounts`, credentials, `oauth_states`, `media_assets`, storage policies. |
| `060_posts.sql` | `posts`, `post_variants`, `post_media`: policy matrix, status guard, `create_post_with_variants`. |
| `070_scheduling.sql` | `scheduled_posts`, `publishing_attempts`, scheduling RPCs, worker functions (claim, complete, fail, continue, verify, release, missed window), plan limit, partial publishing. |
| `080_engagement_ai_automations.sql` | `comments`, `conversations`, `messages`, `webhook_events`, `ai_generations`, `ai_reply_suggestions`, `automation_workflows`, `automation_runs`. |
| `090_analytics_cron_retention.sql` | `analytics_snapshots`, `prediction_models`, `prediction_results`, read RPCs, cron invocation, job heartbeats, retention cleanup. |
| `100_followups_engagement_ai_predictions.sql` | Follow-up migration, part 1: conversation uniqueness, `ensure_conversation`, `ingest_message`, update guards, sync and webhook retry columns, `consume_ai_credits`, `promote_prediction_model`. |
| `110_followups_posts_analytics.sql` | Follow-up migration, part 2: `analytics_top_posts`, `update_post_with_variants`, `reject_post` and the rejection columns. |

### 3.11 Integration and end-to-end files

Integration (`tests/integration/`):

| File | Covers |
|---|---|
| `accounts-refresh.test.ts` | The mock platform answers the adapters' OAuth calls; `runRefreshTokens` marks a revoked account `needs_reauth` and notifies owner and admin once; refreshes a healthy account. |
| `analytics-sync.test.ts` | The sync-analytics job with a fake adapter: one snapshot per account and post per day, idempotent, updates in place, skips accounts that need reconnecting; analytics queries with a member session, including null for an unreported metric and nothing for another workspace. |
| `automations-engine.test.ts` | Event → run → approval queue → decision: one run per workflow for a duplicated event, no run for own activity, AI draft waits for approval and nothing is sent, rejection ends the run; two workers process every run exactly once. |
| `engagement-queries.test.ts` | Comment and inbox queries with member sessions; editor writes; a deleted comment never comes back; the database refuses the same writes from a viewer. |
| `engagement-sync.test.ts` | `runSyncEngagement` with a fake adapter: polls, reads only what is new, keeps the team's changes, retries a failed stored webhook event. |
| `engagement-webhook.test.ts` | Signed webhook through the route: handshake, wrong signature → 401, stored and processed, duplicate delivery → one row, visible only to the workspace, unknown Page ignored; message webhook → one conversation, unread count. |
| `followups-concurrency.test.ts` | `ensure_conversation`, `ingest_message`, `consume_ai_credits` and `promote_prediction_model` under parallel calls. |
| `predictions-train.test.ts` | The train-predictions job stores an active model, is idempotent, fills the real 7-day result; prediction queries with a member session. |
| `publisher-mock-platform.test.ts` | Each adapter's publish outcomes per mock scenario; `findRecentPost` after a lost answer; media flows; the mock's control routes. |
| `publisher-worker.test.ts` | The publisher against the local database and the mock platform (section 3.2). |

End-to-end (`tests/e2e/`):

| Spec | Covers |
|---|---|
| `accounts.spec.ts` | An admin connects and disconnects each platform against the mock; cancel, refused code, no Page, choosing among several Pages, a callback URL used twice, viewer has no controls, signed-out callback. |
| `ai-replies.spec.ts` | "Suggest reply" shows a labelled draft and sends nothing; the approval queue with edit and reject; hidden from a viewer. Stops before any send. |
| `ai-studio.spec.ts` | Six tools; generating captions uses a credit and is labelled synthetic; "Use in composer"; tools disabled when credits are used up; viewer has no AI Studio. |
| `analytics.spec.ts` | No data → says so; stored snapshots as KPIs with "—" for an unreported metric; account filter; CSV export for an editor; refused for a viewer and without a session. |
| `auth.spec.ts` | Section 3.4, plus one h1 and axe on four auth pages. |
| `automations.spec.ts` | An owner builds, dry-runs, activates and pauses a workflow; an editor cannot open it; the auto-send dialog states the risk and requires a daily limit. The opt-in is never confirmed. |
| `comments.spec.ts` | List grouped by post, filters in the address, invalid filter ignored, reply drawer with supported and unsupported controls, hostile comment rendered as text, mark read and archive, viewer read-only. Stops before "Send reply". |
| `dashboard.spec.ts` | Stat cards and widgets per role, "—" with a reason for missing numbers, keyboard reachability, setup checklist of a new workspace. |
| `inbox.spec.ts` | Conversation list and thread at desktop and phone width, status tabs, other workspace not found, closed reply window, viewer read-only, a new message appears without a reload. Stops before "Send message". |
| `media.spec.ts` | An editor uploads an image; a disallowed type is refused; a file used by a scheduled post cannot be deleted; a viewer has no upload control. |
| `posts.spec.ts` | Viewer read-only list; two variants with a validation error that blocks submitting; contributor submits and editor approves; editor sends back with a reason; a contributor cannot edit another user's draft. |
| `predictions.spec.ts` | "Not enough data yet" and no numbers; account picker by keyboard; foreign account id; signed-out redirect. |
| `public-pages.spec.ts` | Six public pages with one h1 and axe; skip link; dark theme applied before first paint; not-found page. |
| `scheduling.spec.ts` | An editor schedules an approved post, sees it on the calendar, moves it with the keyboard and cancels it; a past time is refused; "publish now" through the mock platform with status change and attempt history; contributor and unapproved-draft paths; viewer read-only. |
| `settings.spec.ts` | Audit log (access per role, filters, paging), billing (plan, limits against usage, "billing is not connected"), security, notification preferences persist, notifications page, `/api/health`. |
| `shell.spec.ts` | Shell after sign-in, every navigation link has one h1, skip link, sidebar collapse persists, notification panel, axe on the dashboard in both themes, other tenant not found, 768 and 1440 px, viewer navigation, phone navigation, sign-out. |
| `team.spec.ts` | Viewer sees no management control and the server refuses; invite → accept → listed → removed; wrong account, revoked, expired and malformed invitations; signed-out visitor returns to the invitation; a role change takes effect on the next request. |
| `workspaces.spec.ts` | Onboarding create, rename and delete; taken address; validation; workspace list; `acme` member gets not-found for `globex`; viewer and admin settings; theme saved to the profile; empty name refused. |

What the E2E suite does **not** reach: sending a reply or a message to a platform, auto-send, publishing media, anything that needs stored credentials on the seeded mock accounts, and anything on a real platform.

## 4. Test data

| Source | Use |
|---|---|
| `supabase/seed.sql` | Local development and E2E baseline: three plans, two workspaces (`acme`, `globex`), one user per role in each (`owner@acme.test` … `viewer@globex.test`), mock connected accounts **without credentials** (nothing can be published from them), sample posts per main status. No engagement data, no analytics, no trained model. |
| Rows created by the tests | Integration tests and several E2E specs insert what they need with the secret key of the local stack and remove it afterwards; rows carry a tag or title that is unique to the run and the Playwright project. |
| `tests/fixtures/<platform>/` | Platform response fixtures |
| Volume seed script | **Not built.** There is no `npm run db:seed:volume`. |

Rules: no real customer data, no real tokens, fixed test passwords only for the local stack, every integration test cleans up or uses unique data.

`supabase/config.jsonc` raises two auth rate limits **for the local stack only** so the E2E suite (many sign-ins from one IP) is not throttled: `sign_in_sign_ups` is raised from 30 to 1000 per five minutes (the comment in the file says why), and `token_verifications` is 1000 and `token_refresh` 1500 in the same block. The hosted project must keep Supabase's production limits. `email_sent` stays at 2 per hour, but it only applies when SMTP is enabled; the local mail catcher is not limited by it.

## 5. Commands

| Command | Does | Needs |
|---|---|---|
| `npm run lint` | ESLint | — |
| `npm run typecheck` | `next typegen && tsc --noEmit` | — |
| `npm run test` | Vitest unit and component tests (`vitest run`) | — |
| `npm run test:watch` | Vitest watch mode | — |
| `npm run test:db` | `supabase test db` (pgTAP) | local stack running, migrations applied |
| `npm run test:integration` | `vitest run --config vitest.integration.config.mts`; files run one after another because they share one database | `npx supabase start` and `npm run db:reset` |
| `npm run test:e2e` | `playwright test`: builds, starts the app on port 3000 with the local-stack and mock-platform environment and `AI_PROVIDER=fake`, runs both projects | `npx supabase start`, `npm run db:reset` (the specs rely on the seed users), Playwright browsers installed |
| `npm run check` | lint + typecheck + unit tests + build | — |
| `npm run db:reset` | `supabase db reset` (migrations + seed) | Docker |
| `npm run db:types` | Generate `types/database.types.ts` | local stack |
| `npm run env:local` | Write `.env.development.local` from the running local stack | local stack |

Running the end-to-end tests:

- **On a machine with limited memory run `npm run test:e2e -- --workers=1`.** `playwright.config.ts` sets `fullyParallel: true` and no worker limit, so Playwright otherwise starts several browsers next to the production server and the Supabase containers. The limit is not written into the config; pass it on the command line.
- Outside CI the config reuses a server that already listens on port 3000 (`reuseExistingServer`). Stop `npm run dev` first: a reused dev server does not have the mock-platform environment or the fake AI provider.
- Specs are written to be repeatable without a database reset: what a run creates is tagged and removed.
- Several specs use the secret key of the local stack through `engagement-helpers.ts`, which refuses a non-local URL, so the suite as written cannot run against a hosted project even with `PLAYWRIGHT_BASE_URL` set.
- A single spec or project: `npx playwright test tests/e2e/auth.spec.ts --project=chromium --workers=1`.

## 6. Continuous integration

`.github/workflows/ci.yml` runs on every pull request and on pushes to `main` and `develop`. It has two jobs:

1. **Lint, typecheck, unit tests, build** — `npm ci`, `npm run lint`, `npm run typecheck`, `npm run test`, `npm run build`, with placeholder public environment values.
2. **Migrations and pgTAP** — `npx supabase db start`, `npx supabase db reset`, `npx supabase test db`, then regenerates the types and fails if they differ from the committed `types/database.types.ts`.

Not in CI today:

- Integration tests and end-to-end tests. They run locally only. There is no `e2e.yml`.
- Coverage. No coverage provider is installed.
- The bundle secret scan and the client bundle size check.
- `db-migrate.yml` (nothing is deployed).

This pass read the workflow file only; whether it passes on GitHub is not verified.

## 7. Coverage expectations

Coverage is a signal, not the goal. Targets:

| Area | Line coverage |
|---|---|
| `lib/security`, `lib/dal`, `lib/prediction`, `lib/utils/timezone.ts` | 95% |
| `lib/social/**` (non-network logic), workers | 85% |
| `features/**/schemas.ts`, mappers | 85% |
| UI components | meaningful behaviour tests; no percentage target |

These targets are **not measured**: no coverage tool is configured, so no figure can be quoted.

More important than the numbers: every row of the RLS policy matrix and every scenario in section 3.2 has a test.

## 8. Release gate

Before a production release. None of these has been done; the notes say what stands in the way.

- [ ] All CI jobs green on the release commit. (CI does not yet run integration or E2E.)
- [ ] Cross-tenant suite green; meta-test confirms no untested table.
- [ ] Publishing scenarios green; load test: 1,000 due jobs → all published once at the mock within the delay target. (No load test exists.)
- [ ] Performance: list and analytics queries under targets on the volume seed; Web Vitals checked on preview. (No volume seed, no preview deployment.)
- [ ] Accessibility: axe clean on main pages; manual keyboard pass on composer, calendar, inbox. (Axe covers public, auth and dashboard only.)
- [ ] Manual platform checklist on staging (per enabled platform): connect → publish text → publish image → publish video → read comments → reply → metrics sync → disconnect. (Needs real platform apps and a staging environment.)
- [ ] AI evaluation set reviewed. (Needs an AI provider key.)
- [ ] Security review checklist completed; Supabase Security Advisor clean. (Needs the hosted project to have the schema applied.)
- [ ] Rollback and restore drills done within the last release cycle.

## 9. Official references used

| Topic | URL |
|---|---|
| Next.js with Vitest | https://nextjs.org/docs/app/guides/testing/vitest |
| Next.js with Playwright | https://nextjs.org/docs/app/guides/testing/playwright |
| Supabase local development | https://supabase.com/docs/guides/local-development/overview |
| Supabase CLI getting started | https://supabase.com/docs/guides/local-development/cli/getting-started |
| Supabase managing environments (CI) | https://supabase.com/docs/guides/deployment/managing-environments |
