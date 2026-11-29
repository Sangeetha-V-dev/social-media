---
name: security-review
description: Use before opening a pull request in SocialFlow AI that adds or changes a Server Action, Route Handler, table, RLS policy, webhook, cron route, OAuth flow, token handling, or anything that renders external content.
---

# Security review

Reference: `docs/SECURITY_ARCHITECTURE.md`. Check the diff against each item. Report every failure with file and line; do not approve with open failures.

## Server entry points

- [ ] Session checked with the DAL (`getClaims()` based). No `getSession()` for authorization.
- [ ] `requireWorkspace` and `requirePermission` called before any work.
- [ ] Input parsed with a Zod schema; IDs validated; limits on text length.
- [ ] Entities fetched by `id` **and** `workspace_id`.
- [ ] Returns `ActionResult`; no internal error text sent to the client.
- [ ] Audited actions call `logActivity`.
- [ ] Rate limit and plan limit applied where `docs/API_DOCUMENTATION.md` lists them.

## Data isolation

- [ ] New table has RLS, a policy per operation, indexes, and a cross-tenant pgTAP test.
- [ ] Admin client used only in allowed folders, with `workspace_id` from a trusted source.
- [ ] No `'use cache'` on workspace data.
- [ ] Storage paths start with the workspace ID.

## Secrets and tokens

- [ ] No new `NEXT_PUBLIC_` variable holding a secret; env read through `config/env.ts`.
- [ ] Tokens encrypted before storage; decrypted only in `lib/social/oauth/tokens.ts`.
- [ ] Nothing sensitive in logs, errors, audit metadata, attempt summaries or fixtures.
- [ ] Server-only modules import `'server-only'`.

## External callers

- [ ] Webhook: raw body, signature verified in constant time, de-duplicated, then processed.
- [ ] Cron route: bearer secret verified first; idempotent; safe when run twice.
- [ ] OAuth: single-use `state` bound to user and workspace; PKCE where supported; relative redirects only.

## Untrusted content

- [ ] Comments, messages, profile names and AI output rendered as plain text. No `dangerouslySetInnerHTML`.
- [ ] User-supplied URLs limited to `http(s)`; the server does not fetch them.
- [ ] AI replies and messages pass through the approval queue.

## Honesty

- [ ] No fabricated metrics, predictions, accuracy figures or platform capabilities.
