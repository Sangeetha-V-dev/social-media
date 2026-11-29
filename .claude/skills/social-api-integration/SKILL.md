---
name: social-api-integration
description: Use when building or changing a social platform adapter in SocialFlow AI (OAuth, publishing, comments, messaging, insights, webhooks) or when adding a new platform.
---

# Social platform adapters

Read `docs/SOCIAL_API_INTEGRATIONS.md` (the platform's section) and `docs/PROJECT_ARCHITECTURE.md` section 7.

## Before writing code

1. Open the platform's **current official documentation**. Do not work from memory or blog posts.
2. Confirm: API version, endpoints, scopes, limits, token lifetimes, approval needs.
3. If anything differs from `docs/SOCIAL_API_INTEGRATIONS.md`, or resolves an UNVERIFIED item, update the document in the same pull request.
4. If the official API cannot do the requested thing, stop. Set the capability to `false` and show "Not supported". Never use scraping, browser automation or unofficial endpoints.

## Structure

`src/lib/social/<platform>/`: `adapter.ts`, `client.ts`, `oauth.ts`, `publish.ts`, `comments.ts`, `messages.ts`, `insights.ts`, `webhooks.ts`, `mappers.ts`, `constants.ts`. Create only the files the platform supports.

- Implement the `SocialAdapter` interface from `types.ts`; register in `registry.ts`.
- Never import from another platform's folder.
- Every file starts with `import 'server-only'`.
- API version and limits live in `constants.ts`, with the sunset date when the platform publishes one.

## Rules

- Tokens come only from `oauth/tokens.ts`. Never log them or put them in errors.
- All HTTP goes through `http.ts` (timeout, redaction, rate-limit header parsing).
- Map every failure to a `SocialError` category: `auth`, `rate_limit`, `validation`, `media`, `platform`, `network`, `quota`, `unknown`.
- `publish()` is resumable: return `{ kind: 'continue', state }` for multi-step flows and save progress after each step.
- `validatePost()` enforces documented limits before anything is scheduled.
- Validate platform responses with Zod in `mappers.ts`.
- Webhooks: verify the signature on the raw body, in constant time, before parsing.
- Read publishing limits from the platform at run time where an endpoint exists (Instagram, Threads).

## Tests

- Record fixtures in `tests/fixtures/<platform>/` with tokens and personal data removed.
- Cover: authorize URL, code exchange, refresh, validation boundaries, each publish path, error mapping, webhook signature and parsing, metric mapping.
- CI uses the mock server only. Real calls happen manually on staging with a test account.

## Done when

- Capability matrix updated, feature flag added, `.env.example` updated, document updated, manual staging check recorded.
