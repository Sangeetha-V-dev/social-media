# SocialFlow AI — Testing Strategy

> Part of the SocialFlow AI blueprint. Read `PROJECT_CREATION_BLUEPRINT.md` first.
> Research date: 2026-11-28.

## 1. Goals

1. Prove that tenants are isolated.
2. Prove that publishing happens exactly once.
3. Catch regressions in platform adapters without calling real platforms in CI.
4. Keep the suite fast enough that people run it before every commit.

## 2. Test layers

| Layer | Tool | What it covers | Where | Runs |
|---|---|---|---|---|
| Static | TypeScript (`tsc --noEmit`), ESLint | Types, import boundaries, banned patterns | whole repo | every commit, CI |
| Unit | Vitest | Pure logic: validators, mappers, timezone, retry policy, prediction maths, permission matrix, encryption, prompt builders | `src/**/*.test.ts` | every commit, CI |
| Component | Vitest + Testing Library (`jsdom`) | Interactive **client** components: Dialog, DropdownMenu, Tabs, composer pieces | `src/**/*.test.tsx` | CI |
| Database | pgTAP through `supabase test db` | RLS policies, functions, constraints, concurrency | `supabase/tests/*.sql` | CI on every migration change |
| Integration | Vitest (Node environment) + local Supabase + mock HTTP servers | Workers, Server Actions, Route Handlers against a real local database and fake platforms | `tests/integration/**` | CI |
| End-to-end | Playwright | Real user flows in a browser against a production build | `tests/e2e/**` | CI on pull requests (preview or local build) |
| Accessibility | `@axe-core/playwright` + manual keyboard checks | WCAG issues | inside E2E | CI |
| Manual platform checks | Checklist | One real action per platform on staging | release checklist | before release |

**Important rule from the Next.js docs:** Vitest does not support async Server Components. They are tested through E2E tests. Unit tests target the functions those components call (`queries.ts`, mappers).

Playwright runs against a production build (`next build && next start`) or the Vercel preview URL, not the dev server. With Cache Components, a previous route can stay in the DOM while hidden, so locators must be visibility-aware (`getByRole`, `filter({ visible: true })`).

## 3. What must be tested, by risk

### 3.1 Tenant isolation (highest risk)

For **every** table in `public` and every storage bucket, a pgTAP test file checks:

| Check | Expected |
|---|---|
| RLS is enabled | true |
| Member of workspace B selects rows of workspace A | 0 rows |
| Member of B inserts a row with `workspace_id = A` | error |
| Member of B updates or deletes a row of A | 0 rows affected |
| Each role of workspace A against the policy matrix | allowed or denied exactly as in `DATABASE_SCHEMA.md` section 6.4 |
| Anonymous role | no access |
| Server-only tables (`social_account_credentials`, `oauth_states`, `webhook_events`, `rate_limit_counters`) with any user session | no access |

A shared helper (`supabase/tests/helpers.sql`) creates two workspaces with one user per role and provides `tests.authenticate_as(user)` so each table's test file stays short.

A meta-test queries the catalog and fails if any `public` table has RLS disabled or has no test file.

E2E adds one cross-tenant check through the UI: a signed-in user of workspace B requests `/w/<A>/posts/<id-of-A>` and gets not-found, and calls a Server Action with an ID from A and gets `NOT_FOUND`.

### 3.2 Publishing correctness

| Scenario | Layer | Expected |
|---|---|---|
| Two sessions call `claim_due_publish_jobs` at the same time | pgTAP / integration | No job returned twice |
| Cron route called 10 times in parallel | integration | Each post published once at the mock platform |
| Worker dies after claim | integration (fake clock) | Job reclaimed after lock expiry, no duplicate |
| Platform returns 500, then 200 | integration | Retry after backoff, success, two attempt rows |
| Platform returns 429 with reset header | integration | Next attempt scheduled at reset time |
| Token expired | integration | No retry, account `needs_reauth`, notification |
| Validation error from platform | integration | `failed` at once with reason |
| Timeout after request sent | integration | `needs_verification`; `findRecentPost` hit → marked published; miss → waits for user |
| Multi-step flow (container processing) | integration | `continue` saves state, next run finishes, one post |
| Max attempts reached | integration | `failed`, one notification (dedupe) |
| Job older than the missed-window threshold | integration | Marked failed "missed window", not published |
| Cancel before claim / after claim | pgTAP | Cancelled / `CONFLICT` |
| Account disconnected with pending jobs | integration | Jobs cancelled |
| Wrong or missing cron secret | integration | 401, no work |

### 3.3 Time zones

Table-driven unit tests for `lib/utils/timezone.ts`:
- Zones with positive, negative, half-hour and 45-minute offsets (for example `Asia/Kolkata`, `Asia/Kathmandu`, `America/St_Johns`).
- Daylight-saving start (non-existent local time → rejected) and end (ambiguous local time → first occurrence) for `America/New_York` and `Europe/London`.
- Round trip: local → UTC → local returns the input.
- Calendar day boundaries: a post at 23:30 local appears on the correct local day.

### 3.4 Authentication and authorization

- E2E: register, verify (through the local mail catcher on port 54324), login, logout, forgot and reset password, expired link, redirect back to the requested page, open-redirect attempt in `next` is ignored.
- Unit: permission matrix (every role × every permission as a snapshot that must be changed on purpose).
- Integration: every Server Action is called once without a session (`UNAUTHENTICATED`), once as a viewer (`FORBIDDEN` for mutations), once with invalid input (`VALIDATION`). A generic test iterates over an exported registry of actions so new actions cannot skip this.

### 3.5 Security controls

| Control | Test |
|---|---|
| Encryption | Round trip; tampered tag fails; wrong row ID fails; unknown key version fails; two encryptions of the same value differ |
| OAuth state | Missing, expired, reused, wrong user → rejected |
| Webhook signatures | Known-answer vectors per platform; one changed byte → 401 |
| Cron secret | Constant-time helper; previous secret accepted during rotation |
| Rate limiting | Limit reached returns `RATE_LIMITED`; window resets; concurrent calls do not exceed the limit |
| Log redaction | Logger given objects with `token`, `authorization`, `password` keys outputs `[redacted]` |
| Secrets in bundle | CI step searches the built client output for known secret names and key prefixes (`sb_secret_`, private key markers) |
| Safe redirect | `//evil.example`, `https://evil.example`, `/\evil` rejected |
| Headers | E2E checks CSP, HSTS, `X-Content-Type-Options`, frame protection on a page response |
| XSS | E2E posts a comment fixture containing `<script>` and an `onerror` image; asserts it renders as text and no dialog fires |

### 3.6 Platform adapters

- Real platforms are **never** called from CI.
- Each adapter has fixture-based tests: recorded request and response pairs (with tokens and personal data removed) stored in `tests/fixtures/<platform>/`.
- A small mock HTTP server (plain Node `http`, no extra dependency) replays fixtures and can simulate errors, rate limits and delays. The adapter's base URL is injectable for this purpose.
- Covered per adapter: authorize URL parameters, code exchange, refresh, account listing, `validatePost` boundaries, each publish path, error mapping to categories, rate-limit header parsing, webhook verification and parsing, metric mapping.
- **Contract drift check (manual, scheduled):** once a month and before each release, a person runs a script on staging that performs read-only calls with a test account per platform and compares response shapes to the fixtures. Platform versions with sunset dates (Meta Graph version, LinkedIn `YYYYMM`) are listed with their end dates in `src/lib/social/<platform>/constants.ts` and a unit test fails 60 days before a sunset date.

### 3.7 AI features

- A `FakeAIProvider` returns scripted outputs, including malformed JSON, over-long text and refusals. All feature tests use it.
- Unit: prompt builders (snapshot per version), output schema parsing, platform-length enforcement, credit accounting.
- Prompt-injection cases: comments and messages containing instructions; assert the approval gate still applies and the output is stored as text.
- A small evaluation set per tool is run by a person against the real provider before release. It checks tone, length limits and absence of invented facts; results are saved with the release notes. This is a review, not an automated pass/fail on wording.

### 3.8 Prediction engine

- Synthetic data generators with a known effect (for example "video posts get +40%, Tuesday 18:00 gets +25%") → the model must recover direction and rough size.
- Pure-noise data → the evaluation must report "no improvement over baseline" and the confidence label must be `low`.
- Below-threshold data → `insufficient_data`, no numbers.
- Unit tests for each mathematical function with hand-computed expected values (shrinkage, back-transform, percentile, interval coverage, Brier score).
- Time-based split never puts a later post in the training set (property test).

### 3.9 UI behaviour

- Component tests for keyboard interaction of in-house primitives (focus trap, arrow keys, `Esc`, type-ahead).
- E2E for each main journey in `UI_UX_GUIDELINES.md` section 11.
- Each page is visited in E2E with an empty workspace to verify empty states, and with a forced query error to verify the error boundary.
- Axe scan on every main page in light and dark themes; zero serious or critical violations.
- Responsive checks at 360, 768 and 1440 px for the shell, composer, calendar and inbox.

## 4. Test data

| Source | Use |
|---|---|
| `supabase/seed.sql` | Local development and E2E baseline: plans, two workspaces (`acme`, `globex`), one user per role in each, a few connected mock accounts, sample posts in each status |
| Factories in `tests/helpers/factories.ts` | Integration tests create exactly what they need through the admin client |
| `tests/fixtures/<platform>/` | Recorded platform responses |
| Volume seed script (`npm run db:seed:volume`) | Performance checks: 100,000 posts, 1,000,000 snapshot rows |

Rules: no real customer data, no real tokens, fixed test passwords only for the local stack, every integration test cleans up or uses a unique workspace.

E2E authentication: a Playwright setup project signs in each role once and stores the browser state, so individual specs start already signed in.

## 5. Commands

| Command | Does |
|---|---|
| `npm run lint` | ESLint |
| `npm run typecheck` | `tsc --noEmit` (after `next typegen`) |
| `npm run test` | Vitest unit and component tests |
| `npm run test:watch` | Vitest watch mode |
| `npm run test:integration` | Vitest integration project (needs `supabase start`) |
| `npm run test:db` | `supabase test db` (pgTAP) |
| `npm run test:e2e` | Playwright |
| `npm run check` | lint + typecheck + unit tests + build |
| `npm run db:reset` | `supabase db reset` (migrations + seed) |
| `npm run db:types` | Generate `src/types/database.types.ts` |

## 6. Continuous integration

`ci.yml` on every pull request:

1. Install with the lockfile.
2. Lint and typecheck.
3. Unit and component tests with coverage.
4. Start local Supabase; `supabase db reset`; pgTAP; check that generated types match the committed file.
5. Integration tests.
6. Build; bundle secret scan; client bundle size check.

`e2e.yml` on pull requests after the preview deployment is ready (or against a local production build): Playwright with the mock platform server, axe scans, upload of traces on failure.

Merges to `main` are blocked unless all jobs pass.

## 7. Coverage expectations

Coverage is a signal, not the goal. Targets:

| Area | Line coverage |
|---|---|
| `src/lib/security`, `src/lib/dal`, `src/lib/prediction`, `src/lib/utils/timezone.ts` | 95% |
| `src/lib/social/**` (non-network logic), workers | 85% |
| `src/features/**/schemas.ts`, mappers | 85% |
| UI components | meaningful behaviour tests; no percentage target |

More important than the numbers: every row of the RLS policy matrix and every scenario in section 3.2 has a test.

## 8. Release gate

Before a production release:

- [ ] All CI jobs green on the release commit.
- [ ] Cross-tenant suite green; meta-test confirms no untested table.
- [ ] Publishing scenarios green; load test: 1,000 due jobs → all published once at the mock within the delay target.
- [ ] Performance: list and analytics queries under targets on the volume seed; Web Vitals checked on preview.
- [ ] Accessibility: axe clean on main pages; manual keyboard pass on composer, calendar, inbox.
- [ ] Manual platform checklist on staging (per enabled platform): connect → publish text → publish image → publish video → read comments → reply → metrics sync → disconnect.
- [ ] AI evaluation set reviewed.
- [ ] Security review checklist completed; Supabase Security Advisor clean.
- [ ] Rollback and restore drills done within the last release cycle.

## 9. Official references used

| Topic | URL |
|---|---|
| Next.js with Vitest | https://nextjs.org/docs/app/guides/testing/vitest |
| Next.js with Playwright | https://nextjs.org/docs/app/guides/testing/playwright |
| Supabase local development | https://supabase.com/docs/guides/local-development/overview |
| Supabase CLI getting started | https://supabase.com/docs/guides/local-development/cli/getting-started |
| Supabase managing environments (CI) | https://supabase.com/docs/guides/deployment/managing-environments |
